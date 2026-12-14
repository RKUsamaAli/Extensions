import XCTest

/// The iPhone app must give the same answers as the ProxyDeck extension. The expected values in
/// Fixtures/parity.json are produced by the extension's own TypeScript (ci/fixtures.mjs).
final class ParityTests: XCTestCase {
    struct Fixtures: Decodable {
        struct ScoreCase: Decodable {
            struct Expect: Decodable {
                var value: Int?
                var medianMs: Int?
                var samples: Int
                var okCount: Int
                var lastIp: String?
                var lastOk: Bool?
                var lastMs: Int?
                var stale: Bool
                var ipSince: Double?
                var weekOk: Int
                var weekTotal: Int
                var band: String
                var reliability: Double?
            }
            struct Row: Decodable {
                var t: Double
                var ok: Bool
                var ms: Int?
                var ip: String?
                var source: String
            }
            var name: String
            var results: [Row]
            var now: Double
            var expect: Expect
        }
        struct UsernameCase: Decodable {
            struct Expect: Decodable { var ok: String?; var error: String? }
            var template: String
            var session: Int?
            var country: String
            var city: String
            var tokens: [String]
            var usesSession: Bool
            var expect: Expect
        }
        struct NextSessionCase: Decodable { var current: Int?; var start: Int; var end: Int; var expect: Int }
        struct RoutingCase: Decodable { var name: String; var only: [String]; var bypass: [String]; var direct: [String]; var expect: [String: Bool] }
        struct IpCase: Decodable { var text: String; var expect: String? }
        struct NameCase: Decodable { var name: String; var usernameTemplate: String; var host: String; var port: Int; var expect: String }
        struct RepCase: Decodable {
            struct Expect: Decodable { var text: String; var tone: String }
            var risk: Int?
            var flags: [String]
            var type: String?
            var provider: String?
            var expect: Expect
        }
        var score: [ScoreCase]
        var username: [UsernameCase]
        var nextSession: [NextSessionCase]
        var routing: [RoutingCase]
        var parseIp: [IpCase]
        var displayName: [NameCase]
        var reputation: [RepCase]
    }

    static let fixtures: Fixtures = {
        let bundle = Bundle(for: ParityTests.self)
        guard let url = bundle.url(forResource: "parity", withExtension: "json"), let data = try? Data(contentsOf: url) else {
            fatalError("parity.json is missing from the test bundle")
        }
        do { return try JSONDecoder().decode(Fixtures.self, from: data) } catch { fatalError("parity.json: \(error)") }
    }()

    func testScoreMatchesTheExtension() {
        XCTAssertGreaterThan(Self.fixtures.score.count, 5)
        for c in Self.fixtures.score {
            let rows = c.results.map { CheckResult(t: $0.t, ok: $0.ok, ms: $0.ms, ip: $0.ip, error: nil, source: $0.source) }
            let s = Scoring.score(rows, now: c.now)
            let e = c.expect
            XCTAssertEqual(s.value, e.value, "\(c.name): value")
            XCTAssertEqual(s.medianMs, e.medianMs, "\(c.name): medianMs")
            XCTAssertEqual(s.samples, e.samples, "\(c.name): samples")
            XCTAssertEqual(s.okCount, e.okCount, "\(c.name): okCount")
            XCTAssertEqual(s.lastIp, e.lastIp, "\(c.name): lastIp")
            XCTAssertEqual(s.lastOk, e.lastOk, "\(c.name): lastOk")
            XCTAssertEqual(s.lastMs, e.lastMs, "\(c.name): lastMs")
            XCTAssertEqual(s.stale, e.stale, "\(c.name): stale")
            XCTAssertEqual(s.ipSince, e.ipSince, "\(c.name): ipSince")
            XCTAssertEqual(s.weekOk, e.weekOk, "\(c.name): weekOk")
            XCTAssertEqual(s.weekTotal, e.weekTotal, "\(c.name): weekTotal")
            if let r = e.reliability, let mine = s.reliability {
                XCTAssertEqual(mine, r, accuracy: 1e-9, "\(c.name): reliability")
            } else {
                XCTAssertEqual(s.reliability == nil, e.reliability == nil, "\(c.name): reliability")
            }
            let band: String
            switch s.band {
            case .good: band = "good"
            case .fair: band = "fair"
            case .poor: band = "poor"
            case .none: band = "none"
            }
            XCTAssertEqual(band, e.band, "\(c.name): band")
        }
    }

    func testUsernameTemplatesMatchTheExtension() {
        for c in Self.fixtures.username {
            XCTAssertEqual(Username.tokens(c.template), c.tokens, c.template)
            XCTAssertEqual(Username.usesSession(c.template), c.usesSession, c.template)
            do {
                let out = try Username.render(c.template, session: c.session, country: c.country, city: c.city)
                XCTAssertEqual(out, c.expect.ok, c.template)
                XCTAssertNil(c.expect.error, "\(c.template): the extension refuses this")
            } catch {
                XCTAssertEqual(error.localizedDescription, c.expect.error, c.template)
            }
        }
        for c in Self.fixtures.nextSession {
            XCTAssertEqual(Username.nextSession(c.current, start: c.start, end: c.end), c.expect, "next after \(String(describing: c.current)) in \(c.start)...\(c.end)")
        }
    }

    func testRoutingMatchesTheExtension() {
        for c in Self.fixtures.routing {
            let policy = RoutingPolicy(rules: RoutingRules(bypass: c.bypass, only: c.only), direct: c.direct)
            for (host, proxied) in c.expect.sorted(by: { $0.key < $1.key }) {
                XCTAssertEqual(policy.usesProxy(host), proxied, "\(c.name): \(host) should \(proxied ? "" : "not ")use the proxy")
            }
        }
    }

    func testIpParsingMatchesTheExtension() {
        for c in Self.fixtures.parseIp {
            XCTAssertEqual(ProxyTester.parseIp(c.text), c.expect, "parseIp(\(c.text.debugDescription))")
        }
    }

    func testDisplayNameMatchesTheExtension() throws {
        for c in Self.fixtures.displayName {
            let json: [String: Any] = ["id": "1", "name": c.name, "usernameTemplate": c.usernameTemplate, "host": c.host, "port": c.port]
            let p = try JSONDecoder().decode(ProxyProfile.self, from: JSONSerialization.data(withJSONObject: json))
            XCTAssertEqual(p.displayName, c.expect, "\(c)")
        }
    }

    func testReputationMatchesTheExtension() {
        for c in Self.fixtures.reputation {
            let label = ReputationLabel(IpReputation(risk: c.risk, flags: c.flags, type: c.type, provider: c.provider, checkedAt: 0))
            XCTAssertEqual(label?.text, c.expect.text)
            let tone: String
            switch label?.tone {
            case .ok?: tone = "ok"
            case .warn?: tone = "warn"
            case .bad?: tone = "bad"
            case nil: tone = "nil"
            }
            XCTAssertEqual(tone, c.expect.tone, c.expect.text)
        }
    }
}
