import Foundation

enum ProxyScheme: String, Codable, CaseIterable, Hashable {
    case http, https, socks4, socks5
}

/// A proxy as the server sends it (GET /proxydeck/proxies). Decoding is lenient: missing or
/// null fields get defaults, like the extension's toProfile().
struct ProxyProfile: Codable, Identifiable, Hashable {
    var id: String
    var name: String
    var scheme: ProxyScheme
    var host: String
    var port: Int
    /// Plain username or a template with {session}, {country}, {city}.
    var usernameTemplate: String
    var password: String
    var country: String
    var city: String
    var sessionStart: Int
    var sessionEnd: Int
    var ownerId: String?
    var ownerName: String?

    enum CodingKeys: String, CodingKey {
        case id, name, scheme, host, port, usernameTemplate, password, country, city, sessionStart, sessionEnd, ownerId, ownerName
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = (try? c.decode(String.self, forKey: .id)) ?? String((try? c.decode(Int.self, forKey: .id)) ?? 0)
        name = (try? c.decodeIfPresent(String.self, forKey: .name)) ?? ""
        scheme = ProxyScheme(rawValue: (try? c.decodeIfPresent(String.self, forKey: .scheme)) ?? "http") ?? .http
        host = (try? c.decodeIfPresent(String.self, forKey: .host)) ?? ""
        port = Self.int(c, .port)
        usernameTemplate = (try? c.decodeIfPresent(String.self, forKey: .usernameTemplate)) ?? ""
        password = (try? c.decodeIfPresent(String.self, forKey: .password)) ?? ""
        country = (try? c.decodeIfPresent(String.self, forKey: .country)) ?? ""
        city = (try? c.decodeIfPresent(String.self, forKey: .city)) ?? ""
        sessionStart = Self.int(c, .sessionStart)
        sessionEnd = Self.int(c, .sessionEnd)
        ownerId = try? c.decodeIfPresent(String.self, forKey: .ownerId)
        ownerName = try? c.decodeIfPresent(String.self, forKey: .ownerName)
    }

    private static func int(_ c: KeyedDecodingContainer<CodingKeys>, _ k: CodingKeys) -> Int {
        if let v = try? c.decode(Int.self, forKey: k) { return v }
        if let v = try? c.decode(Double.self, forKey: k) { return Int(v) }
        if let s = try? c.decode(String.self, forKey: k), let v = Int(s) { return v }
        return 0
    }

    /// The user's name, else the username, else host:port (names that only repeat the server don't count).
    var displayName: String {
        let n = name.trimmingCharacters(in: .whitespaces)
        let server = "\(host):\(port)"
        let plain = n.isEmpty || n.lowercased() == server.lowercased() || n.lowercased() == host.lowercased()
        let user = usernameTemplate.trimmingCharacters(in: .whitespaces)
        if !plain { return n }
        if !user.isEmpty { return user }
        return n.isEmpty ? server : n
    }

    var usesSession: Bool { Username.usesSession(usernameTemplate) }

    /// Short country/city label, e.g. "ES · MADRID".
    var place: String {
        [country, city].filter { !$0.isEmpty }.joined(separator: " · ").uppercased()
    }
}

/// One measured attempt through a proxy (times are ms since 1970, like the server).
struct CheckResult: Codable, Hashable {
    var t: Double
    var ok: Bool
    var ms: Int?
    var ip: String?
    var error: String?
    /// "test" (Test), "use" (while connected), "server" (Check now in the panel).
    var source: String
}

struct ProxyStats: Codable, Hashable {
    var results: [CheckResult]
}

/// Exit IP reputation (proxycheck.io), only when an admin switched it on.
struct IpReputation: Codable, Hashable {
    var risk: Int?
    var flags: [String]
    var type: String?
    var provider: String?
    var checkedAt: Double?
}

/// A check waiting to be sent: CheckResult + its proxy + a client id (the server ignores repeats).
struct ServerCheck: Codable, Hashable {
    var id: String
    var proxyId: String
    var t: Double
    var ok: Bool
    var ms: Int?
    var ip: String?
    var error: String?
    var source: String

    init(proxyId: String, result r: CheckResult) {
        id = UUID().uuidString
        self.proxyId = proxyId
        t = r.t; ok = r.ok; ms = r.ms; ip = r.ip; error = r.error; source = r.source
    }
}

struct LogEntry: Codable, Hashable {
    var id: String = UUID().uuidString
    var t: Double = Date().ms
    var level: String = "info"
    var event: String
    var profile: String?
    var profileId: String?
    var detail: String?
}

struct HubUser: Codable, Hashable {
    var id: String
    var username: String
    var role: String?
}

struct HubEntitlement: Codable, Hashable {
    var ext: String?
    var expiresAt: Double?
    var maxDevices: Int?
    var active: Bool?
}

struct Bootstrap: Decodable {
    var user: HubUser
    var entitlement: HubEntitlement?
    var minVersion: String?
    var enabled: Bool?
    var proxyBypass: [String]?
    var proxyMode: String?
    var proxyOnly: [String]?
    var serverTime: Double?
}

/// Which sites use the proxy (admin setting, from bootstrap).
struct RoutingRules: Codable, Hashable {
    /// Sites that never use the proxy.
    var bypass: [String] = []
    /// Not empty: only these sites use the proxy, everything else connects directly.
    var only: [String] = []

    var summary: String {
        if !only.isEmpty { return "Only \(only.count) site\(only.count == 1 ? " uses" : "s use") the proxy" }
        if !bypass.isEmpty { return "Every site except \(bypass.count) use\(bypass.count == 1 ? "s" : "") the proxy" }
        return "Every site uses the proxy"
    }
}

extension Date {
    /// Milliseconds since 1970 (the server's time format).
    var ms: Double { (timeIntervalSince1970 * 1000).rounded() }
    init(ms: Double) { self.init(timeIntervalSince1970: ms / 1000) }
}

/// "just now", "5 min ago", "3 h ago", "2 d ago".
func formatAgo(_ ms: Double?, now: Double = Date().ms) -> String {
    guard let ms, ms > 0 else { return "never" }
    let s = max(0, (now - ms) / 1000)
    if s < 45 { return "just now" }
    if s < 3600 { return "\(Int((s / 60).rounded())) min ago" }
    if s < 86400 { return "\(Int((s / 3600).rounded())) h ago" }
    return "\(Int((s / 86400).rounded())) d ago"
}

func formatMs(_ ms: Int?) -> String {
    guard let ms else { return "–" }
    return ms < 1000 ? "\(ms) ms" : String(format: "%.1f s", Double(ms) / 1000)
}
