import Foundation

/// The widget extension's copy of IntentActions. The intents are LiveActivityIntents, so
/// iOS runs them in the app; if one ever runs here instead, it is saved and the app does it
/// when it next opens.
enum IntentActions {
    static func connect() async throws { SharedStore.pendingAction = "connect" }
    static func disconnect() async { SharedStore.pendingAction = "disconnect" }
    static func newIP() async throws { SharedStore.pendingAction = "newip" }
    static func switchTo(_ id: String) async throws { SharedStore.pendingAction = "switch:\(id)" }
}
