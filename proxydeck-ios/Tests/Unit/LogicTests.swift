import XCTest

/// App-only logic: decoding server data, tunnel settings, routing details iOS needs,
/// error texts, the local proxy's request parsing and the shared store.
final class LogicTests: XCTestCase {
    private func profile(_ json: [String: Any]) throws -> ProxyProfile {
        try JSONDecoder().decode(ProxyProfile.self, from: JSONSerialization.data(withJSONObject: json))
    }

    // MARK: server data

    func testProxyDecodingIsLenient() throws {
        let p = try profile(["id": 42, "scheme": "socks5", "host": "p.example", "port": "1080", "name": NSNull(), "sessionStart": 3.0, "sessionEnd": "9", "country": "es"])
        XCTAssertEqual(p.id, "42")
        XCTAssertEqual(p.scheme, .socks5)
        XCTAssertEqual(p.port, 1080)
        XCTAssertEqual(p.name, "")
        XCTAssertEqual(p.sessionStart, 3)
        XCTAssertEqual(p.sessionEnd, 9)
        XCTAssertEqual(p.password, "")
        XCTAssertEqual(p.place, "ES")
        let unknown = try profile(["id": "x", "scheme": "quic", "host": "h", "port": 1])
        XCTAssertEqual(unknown.scheme, .http, "unknown schemes fall back to HTTP like the extension")
    }

    func testBootstrapDecodesTheRules() throws {
        let json = """
        {"user":{"id":"u1","username":"ali","email":null,"role":"user"},"entitlement":{"ext":"proxydeck","expiresAt":null,"maxDevices":2,"active":true},
         "minVersion":"0.0.0","enabled":true,"catalogVersion":null,"siteConfig":{},"proxyBypass":["bank.example"],"proxyMode":"only","proxyOnly":["shop.example.com"],"serverTime":1}
        """
        let b = try JSONDecoder().decode(Bootstrap.self, from: Data(json.utf8))
        XCTAssertEqual(b.user.username, "ali")
        XCTAssertEqual(b.proxyMode, "only")
        XCTAssertEqual(b.proxyOnly ?? [], ["shop.example.com"])
        XCTAssertEqual(b.proxyBypass ?? [], ["bank.example"])
        XCTAssertEqual(b.entitlement?.maxDevices, 2)
    }

    func testRulesSummary() {
        XCTAssertEqual(RoutingRules().summary, "Every site uses the proxy")
        XCTAssertEqual(RoutingRules(bypass: ["a.com"]).summary, "Every site except 1 uses the proxy")
        XCTAssertEqual(RoutingRules(bypass: ["a.com", "b.com"]).summary, "Every site except 2 use the proxy")
        XCTAssertEqual(RoutingRules(only: ["a.com"]).summary, "Only 1 site uses the proxy")
        XCTAssertEqual(RoutingRules(bypass: ["x.com"], only: ["a.com", "b.com"]).summary, "Only 2 sites use the proxy")
    }

    // MARK: tunnel settings

    func testTunnelConfigFillsTheUsernameAndKeepsTheServerDirect() throws {
        let p = try profile(["id": "p1", "name": "Spain", "scheme": "http", "host": "gw.example", "port": 80,
                             "usernameTemplate": "user-{country}-session-{session}", "password": "pw", "country": "ES", "sessionStart": 5, "sessionEnd": 9])
        let rules = RoutingRules(bypass: ["bank.example"], only: ["shop.example.com"])
        let cfg = try TunnelConfig.make(p, session: 7, rules: rules, apiBase: "https://hub.example.com")
        XCTAssertEqual(cfg.upstream.username, "user-ES-session-7")
        XCTAssertEqual(cfg.upstream.password, "pw")
        XCTAssertEqual(cfg.upstream.host, "gw.example")
        XCTAssertEqual(cfg.direct, ["hub.example.com"])
        XCTAssertEqual(cfg.profileName, "Spain")
        XCTAssertFalse(cfg.policy.usesProxy("hub.example.com"), "the server is never reached through the proxy")
        XCTAssertTrue(cfg.policy.usesProxy("shop.example.com"))
        XCTAssertFalse(cfg.policy.usesProxy("bank.example"))
        XCTAssertThrowsError(try TunnelConfig.make(p, session: nil, rules: rules, apiBase: ""), "no session -> refused, never sent to the proxy")
    }

    func testSessions() {
        XCTAssertEqual(Username.currentSession(nil, start: 5, end: 9), 5)
        XCTAssertEqual(Username.currentSession(7, start: 5, end: 9), 7)
        XCTAssertEqual(Username.currentSession(9, start: 5, end: 9), 9)
        XCTAssertEqual(Username.currentSession(12, start: 5, end: 9), 5, "outside the range after the admin changed it")
        XCTAssertEqual(Username.nextSession(9, start: 5, end: 9), 5, "wraps")
    }

    func testRoutingDetailsForIOS() {
        let all = RoutingPolicy(rules: RoutingRules(bypass: ["*.Bank.Example."]), direct: ["hub.test"])
        XCTAssertEqual(all.matchDomains, [""], "all sites go to the local proxy")
        XCTAssertTrue(all.exceptionList.contains("bank.example"))
        XCTAssertTrue(all.exceptionList.contains("*.bank.example"))
        XCTAssertTrue(all.exceptionList.contains("hub.test"))
        XCTAssertTrue(all.exceptionList.contains("captive.apple.com"), "Wi-Fi login pages keep working")
        for local in ["localhost", "printer", "nas.local", "127.0.0.1", "10.1.2.3", "172.16.0.9", "172.31.255.1", "192.168.1.1", "169.254.1.1", "[::1]"] {
            XCTAssertFalse(all.usesProxy(local), "\(local) is local")
        }
        for remote in ["172.32.0.1", "11.0.0.1", "example.com", "www.example.com."] {
            XCTAssertTrue(all.usesProxy(remote), remote)
        }

        let only = RoutingPolicy(rules: RoutingRules(only: ["shop.example.com", "shop.example.com"]), direct: [])
        XCTAssertEqual(only.matchDomains, ["shop.example.com"] + AppConfig.ipCheckHosts, "no duplicates; the IP checks always go through the proxy")
        XCTAssertFalse(only.usesProxy("badshop.example.com"), "iOS matches by suffix; the local proxy must not")
        XCTAssertTrue(only.usesProxy("api.ipify.org"))
    }

    // MARK: errors and formats

    func testServerErrorTexts() {
        XCTAssertEqual(HubError.message("invalid_credentials", "x", [:]), "Wrong username or password.")
        XCTAssertEqual(HubError.message("device_limit", "", ["maxDevices": 2]), "Device limit reached (2). Ask the admin to remove a device.")
        XCTAssertEqual(HubError.message("update_required", "", ["minVersion": "1.2.0"]), "Please update the ProxyDeck app to version 1.2.0 or newer.")
        XCTAssertEqual(HubError.message("too_many_requests", "", ["retryAfter": 30]), "Too many attempts. Try again in 30 s.")
        XCTAssertEqual(HubError.message("weird", "Server says no", [:]), "Server says no")
        XCTAssertEqual(HubError.message("weird", "", [:]), "Server error (weird)")
        XCTAssertTrue(HubError(code: "device_revoked", status: 401, message: "").signsOut)
        XCTAssertTrue(HubError(code: "no_entitlement", status: 403, message: "").signsOut)
        XCTAssertFalse(HubError(code: "network", status: 0, message: "").signsOut, "no internet must not sign the user out")
        XCTAssertFalse(HubError(code: "update_required", status: 426, message: "").signsOut)
    }

    func testServerAddress() {
        XCTAssertEqual(HubClient.normalize(" hub.example.com/ "), "https://hub.example.com")
        XCTAssertEqual(HubClient.normalize("http://127.0.0.1:47123//"), "http://127.0.0.1:47123")
        XCTAssertEqual(HubClient.normalize(""), "")
    }

    func testFormats() {
        let now = 10_000_000_000.0
        XCTAssertEqual(formatAgo(nil, now: now), "never")
        XCTAssertEqual(formatAgo(now - 10_000, now: now), "just now")
        XCTAssertEqual(formatAgo(now - 5 * 60_000, now: now), "5 min ago")
        XCTAssertEqual(formatAgo(now - 3 * 3_600_000, now: now), "3 h ago")
        XCTAssertEqual(formatAgo(now - 2 * 86_400_000, now: now), "2 d ago")
        XCTAssertEqual(formatMs(nil), "–")
        XCTAssertEqual(formatMs(420), "420 ms")
        XCTAssertEqual(formatMs(1500), "1.5 s")
        var s = Scoring.score([CheckResult(t: now, ok: true, ms: 400, ip: "1.1.1.1", error: nil, source: "test")], now: now)
        XCTAssertEqual(s.nowText, "Working · 400 ms")
        XCTAssertEqual(s.weekText, "100% (1/1)")
        s = Scoring.score([CheckResult(t: now, ok: false, ms: nil, ip: nil, error: "x", source: "use")], now: now)
        XCTAssertEqual(s.nowText, "Failed")
        XCTAssertNil(Scoring.score([], now: now).nowText)
    }

    func testVpnErrorsInPlainWords() {
        let denied = NSError(domain: "NEVPNErrorDomain", code: 5, userInfo: [NSLocalizedDescriptionKey: "permission denied"])
        XCTAssertEqual(VPNErrors.message(denied, simulator: false), "ProxyDeck needs your permission to add a VPN configuration. Tap the switch again and choose Allow.")
        let ipc = NSError(domain: "NEConfigurationErrorDomain", code: 11, userInfo: [NSLocalizedDescriptionKey: "IPC failed"])
        XCTAssertFalse(VPNErrors.message(ipc, simulator: false).contains("IPC"), "no raw iOS texts")
        XCTAssertTrue(VPNErrors.message(ipc, simulator: true).contains("Simulator"))
        XCTAssertTrue(VPNErrors.message(NSError(domain: "NEVPNErrorDomain", code: 2), simulator: false).contains("turned off"))
        XCTAssertTrue(VPNErrors.message(NSError(domain: "Other", code: 9, userInfo: [NSLocalizedDescriptionKey: "boom"]), simulator: false).hasSuffix("boom"))
    }

    func testTunnelStatusTexts() {
        XCTAssertEqual(TunnelState(status: .authFailed).statusText, "The proxy refused the login")
        XCTAssertEqual(TunnelState(status: .error, detail: "No internet connection").statusText, "No internet connection")
        XCTAssertFalse(TunnelState().isOn)
    }

    // MARK: proxy protocol helpers

    func testStatusLineAndIpInBodies() {
        XCTAssertEqual(Upstream.statusCode(Data("HTTP/1.1 407 Proxy Authentication Required\r\n\r\n".utf8)), 407)
        XCTAssertEqual(Upstream.statusCode(Data("HTTP/1.0 200 OK\r\n".utf8)), 200)
        XCTAssertNil(Upstream.statusCode(Data("garbage".utf8)))
        XCTAssertEqual(ProxyTester.ipFromBody("d\r\n203.0.113.9\r\n0\r\n\r\n"), "203.0.113.9", "chunked answer")
        XCTAssertEqual(ProxyTester.ipFromBody("{\"ip\":\"1.2.3.4\"}"), "1.2.3.4")
        XCTAssertNil(ProxyTester.ipFromBody("<html>blocked</html>"))
        XCTAssertEqual(UpstreamProxy(scheme: .http, host: "h", port: 1, username: "u", password: "p").basicAuth, "Basic dTpw")
        XCTAssertFalse(UpstreamProxy(scheme: .http, host: "h", port: 1, username: "", password: "").hasLogin)
        XCTAssertEqual(UpstreamError.authRefused.localizedDescription, "The proxy refused the login (407)")
    }

    func testLocalProxyRequestParsing() throws {
        let head = try XCTUnwrap(RequestHead(Data("GET http://a.test/x?y=1 HTTP/1.1\r\nHost: a.test\r\nProxy-Authorization: Basic Zm9v\r\nX-Two: a: b\r\n\r\n".utf8)))
        XCTAssertEqual(head.method, "GET")
        XCTAssertEqual(head.target, "http://a.test/x?y=1")
        XCTAssertEqual(head.version, "HTTP/1.1")
        XCTAssertEqual(head.headers.count, 3)
        XCTAssertEqual(head.headers[2].0, "X-Two")
        XCTAssertEqual(head.headers[2].1, "a: b")
        XCTAssertNil(RequestHead(Data("nonsense\r\n\r\n".utf8)))

        XCTAssertTrue(ProxySession.hostPort("example.com:8443", defaultPort: 443) == ("example.com", 8443))
        XCTAssertTrue(ProxySession.hostPort("example.com", defaultPort: 443) == ("example.com", 443))
        XCTAssertTrue(ProxySession.hostPort("[2001:db8::1]:443", defaultPort: 80) == ("2001:db8::1", 443))
        XCTAssertTrue(ProxySession.hostPort("[2001:db8::1]", defaultPort: 80) == ("2001:db8::1", 80))
        let reply = ProxySession.reply(502, "nope")
        XCTAssertTrue(reply.hasPrefix("HTTP/1.1 502 Bad Gateway\r\n"))
        XCTAssertTrue(reply.contains("Content-Length: 5\r\n"))
    }

    // MARK: shared store

    func testCheckQueueKeepsTheLatest50AndSurvivesReads() {
        SharedStore.clearAccount()
        defer { SharedStore.clearAccount() }
        for i in 0..<60 {
            SharedStore.queue("app", check: CheckResult(t: Double(i), ok: i % 2 == 0, ms: 100 + i, ip: "1.1.1.1", error: nil, source: "test"), proxyId: "p1")
        }
        XCTAssertEqual(SharedStore.pendingChecks("app").count, 60)
        XCTAssertEqual(SharedStore.pendingChecks("tunnel").count, 0, "each writer has its own queue")
        XCTAssertEqual(SharedStore.stats["p1"]?.results.count, 50)
        XCTAssertEqual(SharedStore.stats["p1"]?.results.first?.t, 10)
        SharedStore.queue("tunnel", log: LogEntry(event: "connect", detail: "x"))
        XCTAssertEqual(SharedStore.pendingLogs("tunnel").first?.event, "connect")
    }

    func testSecretsRoundTripAndSignOutForgetsThem() throws {
        let p = try profile(["id": "p1", "host": "h", "port": 1, "password": "s3cret"])
        SharedStore.tokens = HubTokens(apiBase: "https://hub.test", refreshToken: "r", accessToken: "a", accessExpiresAt: 1)
        SharedStore.profiles = [p]
        SharedStore.selectedId = "p1"
        SharedStore.rules = RoutingRules(only: ["a.com"])
        XCTAssertEqual(SharedStore.tokens.refreshToken, "r")
        XCTAssertEqual(SharedStore.profiles.first?.password, "s3cret")
        let device = SharedStore.deviceId
        XCTAssertTrue(device.hasPrefix("ios-"))
        XCTAssertEqual(SharedStore.deviceId, device, "one id per install")

        SharedStore.clearAccount()
        XCTAssertNil(SharedStore.tokens.refreshToken)
        XCTAssertEqual(SharedStore.tokens.apiBase, "https://hub.test", "the server address stays for the next sign-in")
        XCTAssertTrue(SharedStore.profiles.isEmpty)
        XCTAssertNil(SharedStore.selectedId)
        XCTAssertEqual(SharedStore.rules, RoutingRules())
        XCTAssertEqual(SharedStore.deviceId, device, "the device id survives sign-out")
    }
}
