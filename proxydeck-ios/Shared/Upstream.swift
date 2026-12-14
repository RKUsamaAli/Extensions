import Foundation
import Network

/// The proxy to go through, with the login already filled in (no templates).
struct UpstreamProxy: Codable, Hashable {
    var scheme: ProxyScheme
    var host: String
    var port: Int
    var username: String
    var password: String

    var hasLogin: Bool { !username.isEmpty }

    /// "Basic base64(user:pass)" for HTTP proxies.
    var basicAuth: String {
        "Basic " + Data("\(username):\(password)".utf8).base64EncodedString()
    }
}

enum UpstreamError: LocalizedError, Equatable {
    /// The proxy answered 407 / refused the username and password.
    case authRefused
    /// Couldn't connect to the proxy at all.
    case unreachable(String)
    /// Connected, but the proxy refused to open the site (HTTP status / SOCKS error).
    case refused(String)
    case timeout
    case badReply(String)

    var errorDescription: String? {
        switch self {
        case .authRefused: return "The proxy refused the login (407)"
        case .unreachable(let m): return "Can't reach the proxy: \(m)"
        case .refused(let m): return "The proxy refused: \(m)"
        case .timeout: return "The proxy didn't answer in time"
        case .badReply(let m): return "Unexpected answer from the proxy: \(m)"
        }
    }
}

/// async/await over NWConnection. Reads are buffered so handshakes can read exact sizes;
/// bytes read past a handshake stay in `buffer` for whoever pipes the connection next.
final class Conn: @unchecked Sendable {
    let connection: NWConnection
    private let queue: DispatchQueue
    var buffer = Data()

    init(_ connection: NWConnection, queue: DispatchQueue = DispatchQueue(label: "proxydeck.conn")) {
        self.connection = connection
        self.queue = queue
    }

    convenience init(host: String, port: Int, tls: Bool) {
        let params: NWParameters = tls ? NWParameters(tls: NWProtocolTLS.Options(), tcp: NWProtocolTCP.Options()) : .tcp
        let p = NWEndpoint.Port(rawValue: UInt16(clamping: port)) ?? 80
        self.init(NWConnection(host: NWEndpoint.Host(host), port: p, using: params))
    }

    /// Starts the connection and waits until it is ready.
    func start(timeout: TimeInterval) async throws {
        let once = Once()
        try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
            connection.stateUpdateHandler = { [weak self] state in
                switch state {
                case .ready:
                    if once.fire() { cont.resume() }
                case .failed(let err):
                    if once.fire() { cont.resume(throwing: UpstreamError.unreachable(err.localizedDescription)) }
                case .waiting(let err):
                    // No route / refused: don't wait for the network to change.
                    if once.fire() {
                        self?.connection.cancel()
                        cont.resume(throwing: UpstreamError.unreachable(err.localizedDescription))
                    }
                case .cancelled:
                    if once.fire() { cont.resume(throwing: UpstreamError.unreachable("cancelled")) }
                default:
                    break
                }
            }
            connection.start(queue: queue)
            queue.asyncAfter(deadline: .now() + timeout) { [weak self] in
                if once.fire() {
                    self?.connection.cancel()
                    cont.resume(throwing: UpstreamError.timeout)
                }
            }
        }
    }

    func send(_ data: Data) async throws {
        try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
            connection.send(content: data, completion: .contentProcessed { err in
                if let err { cont.resume(throwing: err) } else { cont.resume() }
            })
        }
    }

    func send(_ text: String) async throws { try await send(Data(text.utf8)) }

    /// The next bytes from the network (or the buffer); nil at end of stream.
    func receive() async throws -> Data? {
        if !buffer.isEmpty {
            let d = Data(buffer)
            buffer = Data()
            return d
        }
        return try await receiveRaw()
    }

    /// Exactly `n` bytes (throws at end of stream).
    func read(exactly n: Int) async throws -> [UInt8] {
        while buffer.count < n {
            guard let more = try await receiveRaw() else { throw UpstreamError.badReply("connection closed") }
            buffer.append(more)
        }
        let out = [UInt8](buffer.prefix(n))
        buffer = Data(buffer.dropFirst(n))
        return out
    }

    /// Everything up to and including `delimiter` (e.g. the end of HTTP headers).
    func read(until delimiter: Data, max: Int = 65536) async throws -> Data {
        while true {
            if let r = buffer.range(of: delimiter) {
                let out = Data(buffer[buffer.startIndex..<r.upperBound])
                buffer = Data(buffer[r.upperBound...])
                return out
            }
            if buffer.count > max { throw UpstreamError.badReply("header too long") }
            guard let more = try await receiveRaw() else { throw UpstreamError.badReply("connection closed") }
            buffer.append(more)
        }
    }

    /// Reads until the other side closes (capped).
    func readAll(max: Int = 256 * 1024) async throws -> Data {
        var out = buffer
        buffer = Data()
        while out.count < max, let more = try await receiveRaw() { out.append(more) }
        return out
    }

    private func receiveRaw() async throws -> Data? {
        while true {
            let d = try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Data?, Error>) in
                connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { data, _, isComplete, err in
                    if let data, !data.isEmpty { cont.resume(returning: data) }
                    else if let err { cont.resume(throwing: err) }
                    else if isComplete { cont.resume(returning: nil) }
                    else { cont.resume(returning: Data()) }
                }
            }
            guard let d else { return nil }
            if !d.isEmpty { return d }
        }
    }

    func cancel() { connection.cancel() }
}

/// A flag that can be set once, from any thread.
final class Once: @unchecked Sendable {
    private var done = false
    private let lock = NSLock()
    /// True the first time only.
    func fire() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        if done { return false }
        done = true
        return true
    }
}

/// Opens connections through the user's proxy.
enum Upstream {
    static let crlf2 = Data("\r\n\r\n".utf8)

    /// A connection to the proxy itself (for plain-HTTP requests through an HTTP proxy).
    static func connectToProxy(_ p: UpstreamProxy, timeout: TimeInterval = 12) async throws -> Conn {
        let c = Conn(host: p.host, port: p.port, tls: p.scheme == .https)
        try await c.start(timeout: timeout)
        return c
    }

    /// A byte stream to `host:port` through the proxy (HTTP CONNECT, SOCKS4a or SOCKS5).
    static func open(_ p: UpstreamProxy, to host: String, port: Int, timeout: TimeInterval = 12) async throws -> Conn {
        let c = try await connectToProxy(p, timeout: timeout)
        do {
            try await withTimeout(timeout) {
                switch p.scheme {
                case .http, .https: try await httpConnect(c, p, host, port)
                case .socks5: try await socks5Connect(c, p, host, port)
                case .socks4: try await socks4Connect(c, p, host, port)
                }
            }
            return c
        } catch {
            c.cancel()
            throw error
        }
    }

    private static func httpConnect(_ c: Conn, _ p: UpstreamProxy, _ host: String, _ port: Int) async throws {
        let target = host.contains(":") ? "[\(host)]:\(port)" : "\(host):\(port)"
        var req = "CONNECT \(target) HTTP/1.1\r\nHost: \(target)\r\n"
        if p.hasLogin { req += "Proxy-Authorization: \(p.basicAuth)\r\n" }
        req += "Proxy-Connection: keep-alive\r\n\r\n"
        try await c.send(req)
        let head = try await c.read(until: crlf2, max: 32 * 1024)
        let code = statusCode(head)
        if code == 407 { throw UpstreamError.authRefused }
        guard let code, (200..<300).contains(code) else { throw UpstreamError.refused("HTTP \(code.map(String.init) ?? "?")") }
    }

    private static func socks5Connect(_ c: Conn, _ p: UpstreamProxy, _ host: String, _ port: Int) async throws {
        try await c.send(Data(p.hasLogin ? [5, 2, 0, 2] : [5, 1, 0]))
        let hello = try await c.read(exactly: 2)
        guard hello[0] == 5 else { throw UpstreamError.badReply("not a SOCKS5 proxy") }
        switch hello[1] {
        case 0: break
        case 2:
            let u = Array(p.username.utf8.prefix(255)), pw = Array(p.password.utf8.prefix(255))
            try await c.send(Data([1, UInt8(u.count)] + u + [UInt8(pw.count)] + pw))
            let r = try await c.read(exactly: 2)
            if r[1] != 0 { throw UpstreamError.authRefused }
        default:
            throw UpstreamError.authRefused
        }
        let h = Array(host.utf8.prefix(255))
        try await c.send(Data([5, 1, 0, 3, UInt8(h.count)] + h + [UInt8((port >> 8) & 0xFF), UInt8(port & 0xFF)]))
        let head = try await c.read(exactly: 4)
        if head[1] != 0 { throw UpstreamError.refused(socks5Error(head[1])) }
        switch head[3] {
        case 1: _ = try await c.read(exactly: 4 + 2)
        case 4: _ = try await c.read(exactly: 16 + 2)
        case 3:
            let len = try await c.read(exactly: 1)
            _ = try await c.read(exactly: Int(len[0]) + 2)
        default: throw UpstreamError.badReply("SOCKS5 address type \(head[3])")
        }
    }

    private static func socks4Connect(_ c: Conn, _ p: UpstreamProxy, _ host: String, _ port: Int) async throws {
        // SOCKS4a: IP 0.0.0.1 + the host name, so the proxy resolves it.
        var msg: [UInt8] = [4, 1, UInt8((port >> 8) & 0xFF), UInt8(port & 0xFF), 0, 0, 0, 1]
        msg += Array(p.username.utf8) + [0] + Array(host.utf8) + [0]
        try await c.send(Data(msg))
        let r = try await c.read(exactly: 8)
        if r[1] == 0x5D { throw UpstreamError.authRefused }
        if r[1] != 0x5A { throw UpstreamError.refused("SOCKS4 code \(r[1])") }
    }

    static func socks5Error(_ code: UInt8) -> String {
        switch code {
        case 1: return "general failure"
        case 2: return "not allowed"
        case 3: return "network unreachable"
        case 4: return "host unreachable"
        case 5: return "connection refused by the site"
        case 6: return "TTL expired"
        default: return "SOCKS error \(code)"
        }
    }

    /// "HTTP/1.1 407 ..." -> 407
    static func statusCode(_ head: Data) -> Int? {
        guard let line = String(data: head.prefix(64), encoding: .utf8)?.split(separator: "\r\n").first else { return nil }
        let parts = line.split(separator: " ")
        return parts.count >= 2 ? Int(parts[1]) : nil
    }

    static func withTimeout<T: Sendable>(_ seconds: TimeInterval, _ body: @escaping @Sendable () async throws -> T) async throws -> T {
        try await withThrowingTaskGroup(of: T.self) { group in
            group.addTask { try await body() }
            group.addTask {
                try await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
                throw UpstreamError.timeout
            }
            defer { group.cancelAll() }
            guard let first = try await group.next() else { throw UpstreamError.timeout }
            return first
        }
    }
}

/// Exit IP check through a proxy: a plain-HTTP request to an IP service, sent through the
/// proxy with its login. Several services are tried in turn; a 407 stops at once.
enum ProxyTester {
    struct Result: Hashable {
        var ip: String
        var ms: Int
    }

    static func check(_ p: UpstreamProxy, timeout: TimeInterval = 10) async throws -> Result {
        var last: Error = UpstreamError.timeout
        for target in AppConfig.ipCheckTargets {
            do {
                return try await checkOne(p, host: target.host, path: target.path, timeout: timeout)
            } catch UpstreamError.authRefused {
                throw UpstreamError.authRefused
            } catch {
                last = error
                // The proxy itself is down: other IP services won't help.
                if case UpstreamError.unreachable = error { break }
            }
        }
        throw last
    }

    static func checkOne(_ p: UpstreamProxy, host: String, path: String, timeout: TimeInterval) async throws -> Result {
        let started = Date()
        let c: Conn
        var req: String
        switch p.scheme {
        case .http, .https:
            c = try await Upstream.connectToProxy(p, timeout: timeout)
            req = "GET http://\(host)\(path) HTTP/1.1\r\nHost: \(host)\r\n"
            if p.hasLogin { req += "Proxy-Authorization: \(p.basicAuth)\r\n" }
        case .socks4, .socks5:
            c = try await Upstream.open(p, to: host, port: 80, timeout: timeout)
            req = "GET \(path) HTTP/1.1\r\nHost: \(host)\r\n"
        }
        defer { c.cancel() }
        req += "User-Agent: ProxyDeck-iOS/\(AppConfig.version)\r\nAccept: */*\r\nConnection: close\r\n\r\n"
        let request = req
        let body: Data = try await Upstream.withTimeout(timeout) {
            try await c.send(request)
            return try await c.readAll(max: 64 * 1024)
        }
        let code = Upstream.statusCode(body)
        if code == 407 { throw UpstreamError.authRefused }
        guard code == 200 else { throw UpstreamError.refused("IP check HTTP \(code.map(String.init) ?? "?")") }
        guard let r = body.range(of: Upstream.crlf2), let ip = ipFromBody(String(decoding: body[r.upperBound...], as: UTF8.self)) else {
            throw UpstreamError.badReply("no IP in the answer")
        }
        return Result(ip: ip, ms: Int(Date().timeIntervalSince(started) * 1000))
    }

    /// {"ip":"1.2.3.4"} or "1.2.3.4\n" -> "1.2.3.4" (same rules as the extension); nil when no IP.
    static func parseIp(_ text: String) -> String? {
        var t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if t.hasPrefix("{") {
            guard let d = t.data(using: .utf8), let obj = try? JSONSerialization.jsonObject(with: d) as? [String: Any] else { return nil }
            t = (obj["ip"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        }
        let parts = t.split(separator: ".", omittingEmptySubsequences: false)
        if parts.count == 4, parts.allSatisfy({ (1...3).contains($0.count) && $0.allSatisfy(\.isASCIIDigit) && Int($0)! <= 255 }) {
            return t
        }
        if t.contains(":"), t.count <= 39, t.allSatisfy({ $0.isHexDigit || $0 == ":" }) { return t }
        return nil
    }

    /// The IP in an HTTP body, plain or chunked ("d\r\n1.2.3.4\r\n0\r\n\r\n").
    static func ipFromBody(_ body: String) -> String? {
        if let ip = parseIp(body) { return ip }
        for line in body.components(separatedBy: "\r\n") {
            if let ip = parseIp(line) { return ip }
        }
        return nil
    }
}

extension Character {
    var isASCIIDigit: Bool { ("0"..."9").contains(self) }
}
