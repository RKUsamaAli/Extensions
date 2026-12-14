import Foundation

/// What the intents do, in the app's process.
@MainActor
enum IntentActions {
    static func connect() async throws {
        await VPNController.shared.load()
        try await ConnectionService.connect()
    }

    static func disconnect() async {
        await VPNController.shared.load()
        ConnectionService.disconnect()
    }

    static func newIP() async throws {
        await VPNController.shared.load()
        try await ConnectionService.newIP()
    }

    static func switchTo(_ id: String) async throws {
        await VPNController.shared.load()
        try await ConnectionService.select(id)
        if !VPNController.shared.isOn { try await ConnectionService.connect(id) }
    }
}
