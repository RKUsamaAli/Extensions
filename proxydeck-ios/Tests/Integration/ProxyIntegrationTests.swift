import XCTest

/// Real traffic through the app's proxy code, against the test proxies in ci/fakes.mjs
/// (start them with `node ci/fakes.mjs`). In CI (PROXYDECK_CI=1) they must be running;
/// elsewhere the tests are skipped when they aren't.
final class ProxyIntegrationTests: XCTestCase {
    static let ci = ProcessInfo.processInfo.environment["PROXYDECK_CI"] == "1"

    let http = UpstreamProxy(scheme: .http, host: "127.0.0.1", port: 18081, username: "user-session-5", password: "secret")
    let socks5 = UpstreamProxy(scheme: .socks5, host: "127.0.0.1", port: 18082, username: "user-session-6", password: "secret")
    let socks4 = UpstreamProxy(scheme: .socks4, host: "127.0.0.1", port: 18083, username: "user-session-7", password: "")
    let noLogin = UpstreamProxy(scheme: .http, host: "127.0.0.1", port: 18081, username: "user", password: "wrong")
    let socks5NoLogin = UpstreamProxy(scheme: .socks5, host: "127.0.0.1", port: 18082, username: "user", password: "wrong")
    let socks4Bad = UpstreamProxy(scheme: .socks4, host: "127.0.0.1", port: 18083, username: "bad", password: "")
    let dead = UpstreamProxy(scheme: .http, host: "127.0.0.1", port: 1, username: "user", password: "secret")

    override func setUp() async throws {
        let c = Conn(host: "127.0.0.1", port: 18080, tls: false)
        do {
            try await c.start(timeout: 2)
            c.cancel()
        } catch {
            if Self.ci { XCTFail("the test proxies are not running (node ci/fakes.mjs)"); throw error }
            throw XCTSkip("start the test proxies with `node ci/fakes.mjs` to run these tests")
        }
    }

    // MARK: exit IP check (Test, Check now, the tunnel's checks)

    func testExitIpThroughEachKindOfProxy() async throws {
        var r = try await ProxyTester.check(http)
        XCTAssertEqual(r.ip, "203.0.113.5")
        XCTAssertGreaterThanOrEqual(r.ms, 0)
        r = try await ProxyTester.check(socks5)
        XCTAssertEqual(r.ip, "203.0.113.6")
        r = try await ProxyTester.check(socks4)
        XCTAssertEqual(r.ip, "203.0.113.7")
    }

    func testNewIpMeansANewSessionInTheUsername() async throws {
        var p = http
        p.username = "user-session-\(Username.nextSession(5, start: 1, end: 50))"
        let r = try await ProxyTester.check(p)
        XCTAssertEqual(r.ip, "203.0.113.6")
    }

    func testWrongLoginIsReportedAsLoginRefused() async {
        for p in [noLogin, socks5NoLogin, socks4Bad] {
            do {
                _ = try await ProxyTester.check(p)
                XCTFail("\(p.scheme) accepted a wrong login")
            } catch {
                XCTAssertEqual(error as? UpstreamError, .authRefused, "\(p.scheme): \(error)")
            }
        }
    }

    func testDeadProxyIsUnreachableNotALoginProblem() async {
        do {
            _ = try await ProxyTester.check(dead, timeout: 3)
            XCTFail("a dead proxy answered")
        } catch {
            guard case UpstreamError.unreachable = error else { return XCTFail("expected unreachable, got \(error)") }
        }
    }

    func testRefusedSiteIsARefusalNotALoginProblem() async {
        for p in [socks5, socks4] {
            do {
                _ = try await Upstream.open(p, to: "blackhole.test", port: 80, timeout: 3)
                XCTFail("\(p.scheme): blackhole.test opened")
            } catch {
                guard case UpstreamError.refused = error else { return XCTFail("\(p.scheme): expected refused, got \(error)") }
            }
        }
    }

    // MARK: the tunnel's local proxy

    final class Events: LocalProxyEvents, @unchecked Sendable {
        private let lock = NSLock()
        private var _worked = 0, _refused = 0, _failed: [String] = []
        var worked: Int { lock.lock(); defer { lock.unlock() }; return _worked }
        var refused: Int { lock.lock(); defer { lock.unlock() }; return _refused }
        var failed: [String] { lock.lock(); defer { lock.unlock() }; return _failed }
        func proxyWorked() { lock.lock(); _worked += 1; lock.unlock() }
        func proxyLoginRefused() { lock.lock(); _refused += 1; lock.unlock() }
        func proxyFailed(_ message: String, site: String) { lock.lock(); _failed.append("\(site): \(message)"); lock.unlock() }
    }

    struct Echo: Decodable {
        var via: String
        var ip: String
        var host: String
        var path: String
    }

    private var nextPort: UInt16 = UInt16.random(in: 30000...39000)

    private func startLocal(_ up: UpstreamProxy, rules: RoutingRules = RoutingRules(), events: Events) async throws -> (LocalProxyServer, UInt16) {
        nextPort += 1
        let srv = LocalProxyServer(port: nextPort, upstream: up, policy: RoutingPolicy(rules: rules, direct: ["hub.test"]))
        srv.events = events
        try await srv.start()
        return (srv, nextPort)
    }

    /// A raw HTTP exchange with the local proxy, the way Safari talks to it.
    private func exchange(_ port: UInt16, _ text: String, then tunnelled: String? = nil) async throws -> (head: String, body: String) {
        let c = Conn(host: "127.0.0.1", port: Int(port), tls: false)
        try await c.start(timeout: 5)
        defer { c.cancel() }
        try await c.send(text)
        if let tunnelled {
            let head = String(decoding: try await c.read(until: Upstream.crlf2), as: UTF8.self)
            guard head.hasPrefix("HTTP/1.1 200") else { return (head, "") }
            try await c.send(tunnelled)
        }
        let all = try await Upstream.withTimeout(10) { try await c.readAll() }
        let s = String(decoding: all, as: UTF8.self)
        guard let r = s.range(of: "\r\n\r\n") else { return (s, "") }
        return (String(s[..<r.lowerBound]), String(s[r.upperBound...]))
    }

    private func echo(_ body: String) throws -> Echo {
        try JSONDecoder().decode(Echo.self, from: Data(body.utf8))
    }

    func testHttpsStyleTunnelThroughEachKindOfProxy() async throws {
        for (up, via, ip) in [(http, "http-connect", "203.0.113.5"), (socks5, "socks5", "203.0.113.6"), (socks4, "socks4", "203.0.113.7")] {
            let events = Events()
            let (srv, port) = try await startLocal(up, events: events)
            defer { srv.stop() }
            let r = try await exchange(port, "CONNECT shop.example.com:443 HTTP/1.1\r\nHost: shop.example.com:443\r\n\r\n",
                                       then: "GET /echo HTTP/1.1\r\nHost: shop.example.com\r\nConnection: close\r\n\r\n")
            XCTAssertTrue(r.head.hasPrefix("HTTP/1.1 200"), "\(up.scheme): \(r.head)")
            let e = try echo(r.body)
            XCTAssertEqual(e.via, via)
            XCTAssertEqual(e.ip, ip)
            XCTAssertEqual(events.worked, 1)
            XCTAssertEqual(events.refused, 0)
        }
    }

    func testPlainHttpThroughEachKindOfProxy() async throws {
        for (up, via) in [(http, "http"), (socks5, "socks5"), (socks4, "socks4")] {
            let events = Events()
            let (srv, port) = try await startLocal(up, events: events)
            defer { srv.stop() }
            let r = try await exchange(port, "GET http://shop.example.com/echo?a=1 HTTP/1.1\r\nHost: shop.example.com\r\nProxy-Connection: keep-alive\r\nProxy-Authorization: Basic bm90Om1pbmU=\r\n\r\n")
            XCTAssertTrue(r.head.hasPrefix("HTTP/1.1 200"), "\(up.scheme): \(r.head)")
            let e = try echo(r.body)
            XCTAssertEqual(e.via, via, "\(up.scheme)")
            XCTAssertEqual(e.path, "/echo?a=1", "\(up.scheme): sites get the path, not the full URL")
            XCTAssertEqual(events.worked, 1)
        }
    }

    func testOnlyTheListedSitesUseTheProxy() async throws {
        let events = Events()
        let (srv, port) = try await startLocal(http, rules: RoutingRules(only: ["shop.example.com"]), events: events)
        defer { srv.stop() }
        // Listed: through the proxy.
        var r = try await exchange(port, "GET http://shop.example.com/echo HTTP/1.1\r\nHost: shop.example.com\r\n\r\n")
        XCTAssertEqual(try echo(r.body).via, "http")
        // The IP check services: always through the proxy.
        r = try await exchange(port, "GET http://api.ipify.org/echo HTTP/1.1\r\nHost: api.ipify.org\r\n\r\n")
        XCTAssertEqual(try echo(r.body).via, "http")
        // Local addresses: direct (to the origin itself).
        r = try await exchange(port, "GET http://127.0.0.1:18080/echo HTTP/1.1\r\nHost: 127.0.0.1:18080\r\n\r\n")
        XCTAssertEqual(try echo(r.body).via, "direct")
        // Not listed (localtest.me resolves to 127.0.0.1): direct, even though iOS sent it here.
        r = try await exchange(port, "CONNECT localtest.me:18080 HTTP/1.1\r\nHost: localtest.me:18080\r\n\r\n",
                               then: "GET /echo HTTP/1.1\r\nHost: localtest.me\r\nConnection: close\r\n\r\n")
        if r.head.contains("can't reach") { throw XCTSkip("no DNS for localtest.me on this machine") }
        XCTAssertTrue(r.head.hasPrefix("HTTP/1.1 200"), r.head)
        XCTAssertEqual(try echo(r.body).via, "direct", "an unlisted site must not use the proxy")
        XCTAssertEqual(events.worked, 2, "only the proxied requests count as proof the proxy works")
    }

    func testWrongLoginThroughTheLocalProxy() async throws {
        for up in [noLogin, socks5NoLogin] {
            let events = Events()
            let (srv, port) = try await startLocal(up, events: events)
            defer { srv.stop() }
            var r = try await exchange(port, "CONNECT shop.example.com:443 HTTP/1.1\r\nHost: shop.example.com:443\r\n\r\n", then: "x")
            XCTAssertTrue(r.head.hasPrefix("HTTP/1.1 502"), "\(up.scheme): \(r.head)")
            r = try await exchange(port, "GET http://shop.example.com/ HTTP/1.1\r\nHost: shop.example.com\r\n\r\n")
            XCTAssertTrue(r.head.hasPrefix("HTTP/1.1 502"), "\(up.scheme): \(r.head)")
            XCTAssertTrue(r.body.contains("refused the login"), r.body)
            XCTAssertEqual(events.refused, 2, "\(up.scheme)")
            XCTAssertEqual(events.worked, 0)
        }
    }

    func testDeadProxyIsReportedAsAFailure() async throws {
        let events = Events()
        let (srv, port) = try await startLocal(dead, events: events)
        defer { srv.stop() }
        let r = try await exchange(port, "CONNECT shop.example.com:443 HTTP/1.1\r\nHost: shop.example.com:443\r\n\r\n", then: "x")
        XCTAssertTrue(r.head.hasPrefix("HTTP/1.1 502"), r.head)
        XCTAssertEqual(events.failed.count, 1)
        XCTAssertTrue(events.failed.first?.hasPrefix("shop.example.com") == true)
    }

    func testSwitchingProxyNeedsNoRestart() async throws {
        let events = Events()
        let (srv, port) = try await startLocal(http, events: events)
        defer { srv.stop() }
        var r = try await exchange(port, "GET http://shop.example.com/echo HTTP/1.1\r\nHost: shop.example.com\r\n\r\n")
        XCTAssertEqual(try echo(r.body).ip, "203.0.113.5")
        srv.upstream = socks5
        r = try await exchange(port, "GET http://shop.example.com/echo HTTP/1.1\r\nHost: shop.example.com\r\n\r\n")
        XCTAssertEqual(try echo(r.body).via, "socks5")
        XCTAssertEqual(try echo(r.body).ip, "203.0.113.6")
        srv.policy = RoutingPolicy(rules: RoutingRules(only: ["other.example"]), direct: [])
        r = try await exchange(port, "GET http://127.0.0.1:18080/echo HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
        XCTAssertEqual(try echo(r.body).via, "direct")
    }

    func testManyConnectionsAtOnce() async throws {
        let events = Events()
        let (srv, port) = try await startLocal(socks5, events: events)
        defer { srv.stop() }
        let ok = try await withThrowingTaskGroup(of: Bool.self) { group in
            for i in 0..<20 {
                group.addTask {
                    let r = try await self.exchange(port, "GET http://shop.example.com/echo?n=\(i) HTTP/1.1\r\nHost: shop.example.com\r\n\r\n")
                    return (try? self.echo(r.body).path) == "/echo?n=\(i)"
                }
            }
            var n = 0
            for try await good in group where good { n += 1 }
            return n
        }
        XCTAssertEqual(ok, 20)
    }
}
