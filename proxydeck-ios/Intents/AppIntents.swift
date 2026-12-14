import AppIntents
import Foundation

// Actions for the Home Screen widget, Control Center, the Lock Screen / Dynamic Island and
// Siri / Shortcuts. They are LiveActivityIntents, so iOS runs them in the app's process
// (where the VPN can be started and switched), even when tapped in a widget.

/// A proxy, for Siri and Shortcuts ("Switch ProxyDeck to Spain 2").
struct ProxyEntity: AppEntity {
    static var typeDisplayRepresentation: TypeDisplayRepresentation = "Proxy"
    static var defaultQuery = ProxyQuery()

    var id: String
    var name: String

    var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(name)") }
}

struct ProxyQuery: EntityQuery {
    func entities(for identifiers: [String]) async throws -> [ProxyEntity] {
        SharedStore.widgetList.items.filter { identifiers.contains($0.id) }.map { ProxyEntity(id: $0.id, name: $0.name) }
    }

    func suggestedEntities() async throws -> [ProxyEntity] {
        SharedStore.widgetList.items.map { ProxyEntity(id: $0.id, name: $0.name) }
    }
}

struct ConnectIntent: LiveActivityIntent {
    static var title: LocalizedStringResource = "Connect"
    static var description = IntentDescription("Turns ProxyDeck on with the selected proxy.")

    func perform() async throws -> some IntentResult {
        try await IntentActions.connect()
        return .result()
    }
}

struct DisconnectIntent: LiveActivityIntent {
    static var title: LocalizedStringResource = "Disconnect"
    static var description = IntentDescription("Turns ProxyDeck off.")

    func perform() async throws -> some IntentResult {
        await IntentActions.disconnect()
        return .result()
    }
}

struct NewIPIntent: LiveActivityIntent {
    static var title: LocalizedStringResource = "New IP"
    static var description = IntentDescription("Moves the current proxy to its next session, for a new exit IP.")

    func perform() async throws -> some IntentResult {
        try await IntentActions.newIP()
        return .result()
    }
}

struct SwitchProxyIntent: LiveActivityIntent {
    static var title: LocalizedStringResource = "Switch proxy"
    static var description = IntentDescription("Uses another proxy (connects if ProxyDeck is off).")

    @Parameter(title: "Proxy")
    var proxy: ProxyEntity

    init() {}

    init(id: String, name: String) {
        self.proxy = ProxyEntity(id: id, name: name)
    }

    func perform() async throws -> some IntentResult {
        try await IntentActions.switchTo(proxy.id)
        return .result()
    }
}

/// The Control Center / Lock Screen / Action button switch.
struct SetConnectedIntent: SetValueIntent, LiveActivityIntent {
    static var title: LocalizedStringResource = "Turn ProxyDeck on or off"

    @Parameter(title: "Connected")
    var value: Bool

    init() {}

    func perform() async throws -> some IntentResult {
        if value { try await IntentActions.connect() } else { await IntentActions.disconnect() }
        return .result()
    }
}
