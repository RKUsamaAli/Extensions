import AppIntents

/// Siri and Shortcuts phrases.
struct ProxyDeckShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: ConnectIntent(), phrases: ["Connect \(.applicationName)", "Turn on \(.applicationName)"],
                    shortTitle: "Connect", systemImageName: "network.badge.shield.half.filled")
        AppShortcut(intent: DisconnectIntent(), phrases: ["Disconnect \(.applicationName)", "Turn off \(.applicationName)"],
                    shortTitle: "Disconnect", systemImageName: "network.slash")
        AppShortcut(intent: NewIPIntent(), phrases: ["New IP in \(.applicationName)", "Get a new \(.applicationName) IP"],
                    shortTitle: "New IP", systemImageName: "arrow.triangle.2.circlepath")
        AppShortcut(intent: SwitchProxyIntent(), phrases: ["Switch \(.applicationName) to \(\.$proxy)", "Use \(\.$proxy) in \(.applicationName)"],
                    shortTitle: "Switch proxy", systemImageName: "arrow.left.arrow.right")
    }
}
