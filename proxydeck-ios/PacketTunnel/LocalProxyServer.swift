import Foundation
import Network

/// What the tunnel wants to hear about from the local proxy.
protocol LocalProxyEvents: AnyObject {
    /// A site opened through the upstream proxy (proof that it works).
    func proxyWorked()
    /// The upstream proxy refused the username/password.
    func proxyLoginRefused()
    /// The upstream proxy couldn't be reached or refused a site.
    func proxyFailed(_ message: String, site: String)
}

/// An HTTP proxy on 127.0.0.1 inside the tunnel extension. iOS sends web traffic to it
/// (the tunnel's proxy settings); it forwards every connection to the user's proxy and adds
/// the login, which iOS's own proxy settings handle poorly.
///  - CONNECT host:port (HTTPS and most traffic): opened through the upstream proxy, then piped.
///  - GET http://... (plain HTTP): sent on with the login (HTTP proxies) or to the site
///    through SOCKS; one request per connection ("Connection: close").
final class LocalProxyServer: @unchecked Sendable {
    private let port: UInt16
    private let queue = DispatchQueue(label: "proxydeck.local-proxy")
    private var listener: NWListener?
    private let lock = NSLock()
    private var _upstream: UpstreamProxy
    private var _policy: RoutingPolicy
    weak var events: LocalProxyEvents?

    init(port: UInt16, upstream: UpstreamProxy, policy: RoutingPolicy) {
        self.port = port
        self._upstream = upstream
        self._policy = policy
    }

    /// The proxy new connections use (switching proxies doesn't need a restart).
    var upstream: UpstreamProxy {
        get { lock.lock(); defer { lock.unlock() }; return _upstream }
        set { lock.lock(); _upstream = newValue; lock.unlock() }
    }

    /// Which sites go through the proxy; the others are opened directly.
    var policy: RoutingPolicy {
        get { lock.lock(); defer { lock.unlock() }; return _policy }
        set { lock.lock(); _policy = newValue; lock.unlock() }
    }

    /// Starts listening; returns once the port is open (or throws).
    func start() async throws {
        let l = try makeListener()
        let once = Once()
        try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
            l.stateUpdateHandler = { state in
                switch state {
                case .ready: if once.fire() { cont.resume() }
                case .failed(let e): if once.fire() { cont.resume(throwing: e) }
                case .cancelled: if once.fire() { cont.resume(throwing: UpstreamError.unreachable("listener cancelled")) }
                default: break
                }
            }
            l.start(queue: queue)
            listener = l
        }
    }

    func start() throws {
        let l = try makeListener()
        l.start(queue: queue)
        listener = l
    }

    private func makeListener() throws -> NWListener {
        let params = NWParameters.tcp
        params.allowLocalEndpointReuse = true
        params.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: NWEndpoint.Port(rawValue: port) ?? 9178)
        let l = try NWListener(using: params)
        l.newConnectionHandler = { [weak self] conn in
            guard let self else { conn.cancel(); return }
            let session = ProxySession(client: Conn(conn, queue: self.queue), server: self)
            Task { await session.run() }
        }
        return l
    }

    func stop() {
        listener?.cancel()
        listener = nil
    }
}

/// One client connection to the local proxy.
final class ProxySession: @unchecked Sendable {
    let client: Conn
    let server: LocalProxyServer

    init(client: Conn, server: LocalProxyServer) {
        self.client = client
        self.server = server
    }

    func run() async {
        var upstreamConn: Conn?
        var site = ""
        defer {
            client.cancel()
            upstreamConn?.cancel()
        }
        do {
            try await client.start(timeout: 10)
            let headData = try await client.read(until: Upstream.crlf2, max: 64 * 1024)
            guard let head = RequestHead(headData) else {
                try? await client.send(Self.reply(400, "Bad request"))
                return
            }
            let up = server.upstream
            let policy = server.policy
            if head.method == "CONNECT" {
                let (host, port) = Self.hostPort(head.target, defaultPort: 443)
                site = host
                let viaProxy = policy.usesProxy(host)
                let c: Conn
                if viaProxy { c = try await Upstream.open(up, to: host, port: port) } else { c = try await Self.direct(host, port) }
                upstreamConn = c
                try await client.send("HTTP/1.1 200 Connection established\r\n\r\n")
                if viaProxy { server.events?.proxyWorked() }
                await Self.pipe(client, c)
            } else {
                guard let url = URL(string: head.target), let host = url.host else {
                    try? await client.send(Self.reply(400, "Bad request"))
                    return
                }
                site = host
                var headers = head.headers.filter {
                    !["proxy-authorization", "proxy-connection", "connection", "keep-alive"].contains($0.0.lowercased())
                }
                headers.append(("Connection", "close"))
                let c: Conn
                let line: String
                var path = url.path.isEmpty ? "/" : url.path
                if let q = url.query { path += "?" + q }
                let viaProxy = policy.usesProxy(host)
                switch viaProxy ? up.scheme : nil {
                case nil:
                    // Not a proxied site: straight to it.
                    c = try await Self.direct(host, url.port ?? 80)
                    line = "\(head.method) \(path) \(head.version)"
                case .http?, .https?:
                    c = try await Upstream.connectToProxy(up)
                    if up.hasLogin { headers.append(("Proxy-Authorization", up.basicAuth)) }
                    line = "\(head.method) \(head.target) \(head.version)"
                case .socks4?, .socks5?:
                    c = try await Upstream.open(up, to: host, port: url.port ?? 80)
                    line = "\(head.method) \(path) \(head.version)"
                }
                upstreamConn = c
                var out = line + "\r\n"
                for (k, v) in headers { out += "\(k): \(v)\r\n" }
                out += "\r\n"
                try await c.send(Data(out.utf8) + client.buffer)
                client.buffer = Data()
                // An HTTP proxy answers 407 here when it refuses the login.
                let first = try await c.receive()
                if let first {
                    if viaProxy, Upstream.statusCode(first) == 407 {
                        server.events?.proxyLoginRefused()
                        try? await client.send(Self.reply(502, "\(AppConfig.brand): the proxy refused the login."))
                        return
                    }
                    if viaProxy { server.events?.proxyWorked() }
                    try await client.send(first)
                }
                await Self.pipe(client, c)
            }
        } catch UpstreamError.authRefused {
            server.events?.proxyLoginRefused()
            try? await client.send(Self.reply(502, "\(AppConfig.brand): the proxy refused the login."))
        } catch let e as UpstreamError {
            if case .refused = e {
                // The proxy is fine; this one site couldn't be opened through it.
            } else {
                server.events?.proxyFailed(e.localizedDescription, site: site)
            }
            try? await client.send(Self.reply(502, "\(AppConfig.brand): \(e.localizedDescription)"))
        } catch {
            // The browser went away, or a read failed mid-transfer: nothing to report.
        }
    }

    /// A connection straight to the site (not through the proxy).
    static func direct(_ host: String, _ port: Int) async throws -> Conn {
        let c = Conn(host: host, port: port, tls: false)
        do {
            try await c.start(timeout: 12)
        } catch {
            // The site itself is down: not the proxy's fault.
            throw UpstreamError.refused("can't reach \(host)")
        }
        return c
    }

    /// Copies bytes both ways until either side closes.
    static func pipe(_ a: Conn, _ b: Conn) async {
        await withTaskGroup(of: Void.self) { group in
            group.addTask { await copy(from: a, to: b) }
            group.addTask { await copy(from: b, to: a) }
            _ = await group.next()
            a.cancel()
            b.cancel()
            group.cancelAll()
        }
    }

    private static func copy(from: Conn, to: Conn) async {
        while true {
            guard let d = try? await from.receive() else { return }
            if d.isEmpty { continue }
            do { try await to.send(d) } catch { return }
        }
    }

    static func hostPort(_ target: String, defaultPort: Int) -> (String, Int) {
        if target.hasPrefix("["), let end = target.firstIndex(of: "]") {
            let host = String(target[target.index(after: target.startIndex)..<end])
            let rest = target[target.index(after: end)...]
            return (host, rest.hasPrefix(":") ? Int(rest.dropFirst()) ?? defaultPort : defaultPort)
        }
        let parts = target.split(separator: ":")
        if parts.count == 2, let p = Int(parts[1]) { return (String(parts[0]), p) }
        return (target, defaultPort)
    }

    static func reply(_ code: Int, _ text: String) -> String {
        let reason = code == 400 ? "Bad Request" : "Bad Gateway"
        let body = text + "\n"
        return "HTTP/1.1 \(code) \(reason)\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: \(body.utf8.count)\r\nConnection: close\r\n\r\n\(body)"
    }
}

/// The request line and headers of an HTTP request.
struct RequestHead {
    var method: String
    var target: String
    var version: String
    var headers: [(String, String)]

    init?(_ data: Data) {
        guard let text = String(data: data, encoding: .utf8) ?? String(data: data, encoding: .isoLatin1) else { return nil }
        var lines = text.components(separatedBy: "\r\n")
        guard !lines.isEmpty else { return nil }
        let first = lines.removeFirst().split(separator: " ", maxSplits: 2).map(String.init)
        guard first.count == 3 else { return nil }
        method = first[0].uppercased()
        target = first[1]
        version = first[2]
        headers = lines.compactMap { line in
            guard let i = line.firstIndex(of: ":") else { return nil }
            return (String(line[..<i]).trimmingCharacters(in: .whitespaces), String(line[line.index(after: i)...]).trimmingCharacters(in: .whitespaces))
        }
    }
}
