import Foundation

/// Sign-in state the app keeps (tokens in the keychain).
struct HubTokens: Codable, Hashable {
    var apiBase: String = ""
    var refreshToken: String?
    var accessToken: String?
    var accessExpiresAt: Double?
}

/// The proxy the tunnel uses, with the login filled in. Written by the app (or an intent)
/// before connecting or switching; read by the tunnel.
struct TunnelConfig: Codable, Hashable {
    var profileId: String
    var profileName: String
    var upstream: UpstreamProxy
    var rules: RoutingRules
    /// Hosts that always connect directly (the OrbitHub server).
    var direct: [String]
}

/// What the tunnel is doing; written by the tunnel, read by the app and the widgets.
struct TunnelState: Codable, Hashable {
    enum Status: String, Codable { case off, connecting, connected, error, authFailed }
    var status: Status = .off
    var profileId: String?
    var profileName: String?
    var detail: String = ""
    var exitIp: String?
    var latencyMs: Int?
    var checkedAt: Double?
    var updatedAt: Double = Date().ms

    /// Darwin notification posted by the tunnel when the status changes.
    static let changedNotification = "proxydeck.tunnelStateChanged"

    var isOn: Bool { status != .off }

    var statusText: String {
        switch status {
        case .off: return "Off"
        case .connecting: return "Connecting…"
        case .connected: return "Connected"
        case .error: return detail.isEmpty ? "Problem with the proxy" : detail
        case .authFailed: return "The proxy refused the login"
        }
    }
}

/// One proxy as the widgets show it (no secrets).
struct WidgetProxy: Codable, Hashable, Identifiable {
    var id: String
    var name: String
    var place: String
    var score: Int?
    var stale: Bool
    var nowText: String?
}

/// Everything the widgets need, written by the app after each refresh.
struct WidgetList: Codable, Hashable {
    var signedIn: Bool = false
    var selectedId: String?
    var items: [WidgetProxy] = []
    var rulesSummary: String = ""
}

/// Shared state in the App Group: small values in UserDefaults, lists in container files,
/// secrets in the keychain.
enum SharedStore {
    static var defaults: UserDefaults { UserDefaults(suiteName: AppConfig.appGroup) ?? .standard }

    private static var container: URL {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: AppConfig.appGroup)
            ?? FileManager.default.temporaryDirectory
    }

    static func readFile<T: Decodable>(_ type: T.Type, _ name: String) -> T? {
        guard let d = try? Data(contentsOf: container.appendingPathComponent(name)) else { return nil }
        return try? JSONDecoder().decode(T.self, from: d)
    }

    static func writeFile<T: Encodable>(_ value: T, _ name: String) {
        guard let d = try? JSONEncoder().encode(value) else { return }
        try? d.write(to: container.appendingPathComponent(name), options: .atomic)
    }

    private static func value<T: Decodable>(_ type: T.Type, _ key: String) -> T? {
        guard let d = defaults.data(forKey: key) else { return nil }
        return try? JSONDecoder().decode(T.self, from: d)
    }

    private static func setValue<T: Encodable>(_ v: T?, _ key: String) {
        if let v, let d = try? JSONEncoder().encode(v) { defaults.set(d, forKey: key) } else { defaults.removeObject(forKey: key) }
    }

    // MARK: secrets

    static var tokens: HubTokens {
        get { Keychain.get(HubTokens.self, "tokens") ?? HubTokens() }
        set { Keychain.put(newValue, "tokens") }
    }

    /// One id per install, kept across sign-outs (the server counts devices by it).
    static var deviceId: String {
        if let d = Keychain.data("deviceId"), let s = String(data: d, encoding: .utf8), !s.isEmpty { return s }
        let s = "ios-" + UUID().uuidString.lowercased()
        Keychain.set(Data(s.utf8), for: "deviceId")
        return s
    }

    /// Proxies with their passwords.
    static var profiles: [ProxyProfile] {
        get { Keychain.get([ProxyProfile].self, "profiles") ?? [] }
        set { Keychain.put(newValue, "profiles") }
    }

    static var tunnelConfig: TunnelConfig? {
        get { Keychain.get(TunnelConfig.self, "tunnelConfig") }
        set { Keychain.put(newValue, "tunnelConfig") }
    }

    // MARK: plain state

    static var selectedId: String? {
        get { defaults.string(forKey: "selectedId") }
        set { defaults.set(newValue, forKey: "selectedId") }
    }

    /// Current {session} per proxy id ("New IP" moves to the next one).
    static var sessions: [String: Int] {
        get { value([String: Int].self, "sessions") ?? [:] }
        set { setValue(newValue, "sessions") }
    }

    static var rules: RoutingRules {
        get { value(RoutingRules.self, "rules") ?? RoutingRules() }
        set { setValue(newValue, "rules") }
    }

    static var user: HubUser? {
        get { value(HubUser.self, "user") }
        set { setValue(newValue, "user") }
    }

    static var entitlement: HubEntitlement? {
        get { value(HubEntitlement.self, "entitlement") }
        set { setValue(newValue, "entitlement") }
    }

    static var tunnelState: TunnelState {
        get { value(TunnelState.self, "tunnelState") ?? TunnelState() }
        set { setValue(newValue, "tunnelState") }
    }

    static var widgetList: WidgetList {
        get { value(WidgetList.self, "widgetList") ?? WidgetList() }
        set { setValue(newValue, "widgetList") }
    }

    /// An action a widget asked for while the app wasn't running it (done at next launch).
    static var pendingAction: String? {
        get { defaults.string(forKey: "pendingAction") }
        set { defaults.set(newValue, forKey: "pendingAction") }
    }

    // MARK: lists (container files)

    static var stats: [String: ProxyStats] {
        get { readFile([String: ProxyStats].self, "stats.json") ?? [:] }
        set { writeFile(newValue, "stats.json") }
    }

    static var ipInfo: [String: IpReputation] {
        get { readFile([String: IpReputation].self, "ipinfo.json") ?? [:] }
        set { writeFile(newValue, "ipinfo.json") }
    }

    /// Checks and logs waiting to be sent to the server. The tunnel and the app each have their
    /// own queue file, so they never overwrite each other's entries.
    static func pendingChecks(_ who: String) -> [ServerCheck] { readFile([ServerCheck].self, "checks-\(who).json") ?? [] }
    static func setPendingChecks(_ who: String, _ v: [ServerCheck]) { writeFile(Array(v.suffix(500)), "checks-\(who).json") }
    static func pendingLogs(_ who: String) -> [LogEntry] { readFile([LogEntry].self, "logs-\(who).json") ?? [] }
    static func setPendingLogs(_ who: String, _ v: [LogEntry]) { writeFile(Array(v.suffix(500)), "logs-\(who).json") }

    static func queue(_ who: String, check: CheckResult, proxyId: String) {
        setPendingChecks(who, pendingChecks(who) + [ServerCheck(proxyId: proxyId, result: check)])
        var s = stats
        var entry = s[proxyId] ?? ProxyStats(results: [])
        entry.results = Array((entry.results + [check]).suffix(50))
        s[proxyId] = entry
        stats = s
    }

    static func queue(_ who: String, log: LogEntry) {
        setPendingLogs(who, pendingLogs(who) + [log])
    }

    /// Forget everything of the signed-in user (the device id stays).
    static func clearAccount() {
        tokens = HubTokens(apiBase: tokens.apiBase)
        profiles = []
        tunnelConfig = nil
        user = nil
        entitlement = nil
        rules = RoutingRules()
        selectedId = nil
        sessions = [:]
        stats = [:]
        ipInfo = [:]
        widgetList = WidgetList()
        for who in ["app", "tunnel"] {
            setPendingChecks(who, [])
            setPendingLogs(who, [])
        }
    }
}
