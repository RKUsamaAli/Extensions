import XCTest

/// The app's server client against a real OrbitHub (ci/hub.cjs, seeded with test accounts).
/// Set HUB_URL (CI does) to run them; otherwise they are skipped.
final class HubIntegrationTests: XCTestCase {
    static let hubURL = ProcessInfo.processInfo.environment["HUB_URL"] ?? ""

    struct ProxyList: Decodable { var items: [ProxyProfile] }
    struct ChecksReply: Decodable { var stats: [String: ProxyStats] }

    override func setUp() async throws {
        if Self.hubURL.isEmpty {
            if ProxyIntegrationTests.ci { XCTFail("HUB_URL is not set") }
            throw XCTSkip("set HUB_URL (node ci/hub.cjs) to run these tests")
        }
        await HubClient.shared.clearTokens()
        SharedStore.clearAccount()
    }

    override func tearDown() async throws {
        await HubClient.shared.clearTokens()
        SharedStore.clearAccount()
    }

    private func signIn(_ user: String = "ali", _ password: String = "password-123") async throws -> HubUser {
        try await HubClient.shared.login(username: user, password: password, apiBase: Self.hubURL)
    }

    func testSignInLoadsTheRulesAndProxies() async throws {
        let user = try await signIn()
        XCTAssertEqual(user.username, "ali")
        let signedIn = await HubClient.shared.signedIn
        XCTAssertTrue(signedIn)
        XCTAssertNotNil(SharedStore.tokens.refreshToken, "kept for the next launch")

        let boot = try await HubClient.shared.get("/bootstrap?ext=proxydeck", as: Bootstrap.self)
        XCTAssertEqual(boot.proxyMode, "only")
        XCTAssertEqual(Set(boot.proxyOnly ?? []), ["shop.example.com", "api.test"])
        XCTAssertEqual(boot.proxyBypass ?? [], ["bank.example"])
        XCTAssertEqual(boot.entitlement?.active, true)

        let list = try await HubClient.shared.get("/proxydeck/proxies", as: ProxyList.self)
        XCTAssertEqual(Set(list.items.map(\.displayName)), ["Fake HTTP", "Fake SOCKS5", "Fake SOCKS4", "Wrong password"])
        let http = try XCTUnwrap(list.items.first { $0.displayName == "Fake HTTP" })
        XCTAssertEqual(http.scheme, .http)
        XCTAssertEqual(http.password, "secret", "the app needs the password to log in to the proxy")
        XCTAssertTrue(http.usesSession)
        XCTAssertEqual(http.sessionEnd, 50)
    }

    func testTheWholeFlowSignInTestReportAndSeeTheScore() async throws {
        _ = try await signIn()
        let list = try await HubClient.shared.get("/proxydeck/proxies", as: ProxyList.self)
        let boot = try await HubClient.shared.get("/bootstrap?ext=proxydeck", as: Bootstrap.self)
        let rules = RoutingRules(bypass: boot.proxyBypass ?? [], only: boot.proxyMode == "only" ? (boot.proxyOnly ?? []) : [])
        let http = try XCTUnwrap(list.items.first { $0.displayName == "Fake HTTP" })
        let cfg = try TunnelConfig.make(http, session: 3, rules: rules, apiBase: SharedStore.tokens.apiBase)
        XCTAssertEqual(cfg.direct, ["127.0.0.1"], "the server itself is never proxied")
        XCTAssertTrue(cfg.policy.usesProxy("shop.example.com"))
        XCTAssertFalse(cfg.policy.usesProxy("news.example"))

        // Test the proxy (needs ci/fakes.mjs) and report it like the app does.
        let r = try await ProxyTester.check(cfg.upstream)
        XCTAssertEqual(r.ip, "203.0.113.3")
        let check = ServerCheck(proxyId: http.id, result: CheckResult(t: Date().ms, ok: true, ms: r.ms, ip: r.ip, error: nil, source: "test"))
        let item: [String: Any] = ["id": check.id, "proxyId": check.proxyId, "t": check.t, "ok": true, "ms": r.ms, "ip": r.ip, "source": "test"]
        try await HubClient.shared.post("/proxydeck/checks", ["items": [item]] as [String: Any])
        // Sending the same check twice doesn't count it twice.
        try await HubClient.shared.post("/proxydeck/checks", ["items": [item]] as [String: Any])

        let stats = try await HubClient.shared.get("/proxydeck/checks", as: ChecksReply.self).stats
        let rows = try XCTUnwrap(stats[http.id]?.results)
        XCTAssertEqual(rows.filter { $0.ip == "203.0.113.3" }.count, 1)
        let score = Scoring.score(rows)
        XCTAssertNotNil(score.value)
        XCTAssertEqual(score.lastIp, "203.0.113.3")
        XCTAssertEqual(score.nowText?.hasPrefix("Working"), true)

        let log: [String: Any] = ["id": UUID().uuidString, "t": Date().ms, "level": "info", "event": "connect", "detail": "iOS integration test"]
        try await HubClient.shared.post("/proxydeck/logs", ["items": [log]] as [String: Any])
    }

    func testWrongPasswordSaysSo() async {
        do {
            _ = try await signIn("ali", "not-the-password")
            XCTFail("signed in with a wrong password")
        } catch {
            XCTAssertEqual(error.localizedDescription, "Wrong username or password.")
        }
        XCTAssertNil(SharedStore.tokens.refreshToken)
    }

    func testAccountWithoutProxyDeckAccess() async {
        do {
            _ = try await signIn("nobody")
            XCTFail("signed in without access")
        } catch {
            XCTAssertEqual((error as? HubError)?.code, "no_entitlement", "\(error)")
            XCTAssertEqual(error.localizedDescription, "Your account has no access to ProxyDeck. Contact the admin.")
        }
    }

    func testExpiredAccessTokenIsRenewedQuietly() async throws {
        _ = try await signIn()
        var t = SharedStore.tokens
        t.accessToken = nil
        SharedStore.tokens = t
        _ = try await HubClient.shared.get("/bootstrap?ext=proxydeck", as: Bootstrap.self)
        XCTAssertNotNil(SharedStore.tokens.accessToken)

        t = SharedStore.tokens
        t.accessExpiresAt = Date().ms - 1000
        SharedStore.tokens = t
        _ = try await HubClient.shared.get("/bootstrap?ext=proxydeck", as: Bootstrap.self)
        XCTAssertGreaterThan(SharedStore.tokens.accessExpiresAt ?? 0, Date().ms)
    }

    func testRevokedSignInSignsOut() async throws {
        _ = try await signIn()
        var t = SharedStore.tokens
        t.accessToken = nil
        t.refreshToken = "revoked-or-made-up"
        SharedStore.tokens = t
        do {
            _ = try await HubClient.shared.get("/bootstrap?ext=proxydeck", as: Bootstrap.self)
            XCTFail("a bad refresh token was accepted")
        } catch {
            XCTAssertTrue((error as? HubError)?.signsOut == true, "\(error)")
        }
        let signedIn = await HubClient.shared.signedIn
        XCTAssertFalse(signedIn, "the app goes back to the sign-in screen")
    }

    func testServerDownIsANetworkErrorNotASignOut() async throws {
        _ = try await signIn()
        var t = SharedStore.tokens
        t.apiBase = "http://127.0.0.1:1"
        SharedStore.tokens = t
        do {
            _ = try await HubClient.shared.get("/bootstrap?ext=proxydeck", as: Bootstrap.self)
            XCTFail("reached a server that isn't there")
        } catch {
            XCTAssertEqual((error as? HubError)?.code, "network")
        }
        let signedIn = await HubClient.shared.signedIn
        XCTAssertTrue(signedIn, "no connection must not sign the user out")
    }

    func testSignOut() async throws {
        _ = try await signIn()
        await HubClient.shared.logout()
        let signedIn = await HubClient.shared.signedIn
        XCTAssertFalse(signedIn)
    }
}
