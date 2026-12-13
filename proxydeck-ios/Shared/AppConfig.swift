import Foundation

/// Names and ids shared by the app, the tunnel and the widgets.
enum AppConfig {
    static let brand = "ProxyDeck"
    static let hubName = "OrbitHub"
    /// Extension id on the server: the app signs in as ProxyDeck (same access, same proxies).
    static let ext = "proxydeck"

    private static func info(_ key: String) -> String? {
        let v = Bundle.main.object(forInfoDictionaryKey: key) as? String
        return v?.isEmpty == false ? v : nil
    }

    /// App Group shared by the three targets (container files, settings and keychain items).
    static var appGroup: String { info("AppGroupID") ?? "group.com.example.proxydeck" }
    /// Bundle id of the packet tunnel extension (app only).
    static var tunnelBundleId: String { info("TunnelBundleID") ?? "com.example.proxydeck.tunnel" }
    /// Server address pre-filled on the sign-in screen.
    static var defaultServer: String { info("DefaultServer") ?? "" }

    /// Launched by the UI tests: no permission prompts, no Live Activities.
    static var isUITest: Bool { ProcessInfo.processInfo.arguments.contains("-UITests") }

    static var version: String { info("CFBundleShortVersionString") ?? "1.0.0" }
    /// What the server sees. "+ios" gives the app its own minimum version in Settings.
    static var clientVersion: String { "\(version)+ios" }

    /// Local HTTP proxy inside the tunnel extension (Safari and apps connect to it, it adds the login).
    static let localProxyPort: UInt16 = 9178

    /// Services that return the caller's IP: always through the proxy, also in "only these sites" mode.
    static let ipCheckHosts = ["api.ipify.org", "icanhazip.com", "checkip.amazonaws.com"]
    /// Plain-HTTP IP checks (host, path), tried in turn.
    static let ipCheckTargets: [(host: String, path: String)] = [
        ("api.ipify.org", "/?format=json"),
        ("icanhazip.com", "/"),
        ("checkip.amazonaws.com", "/"),
    ]
}
