import Foundation
import WidgetKit

/// Connect, switch proxy, new IP, turn off: used by the app's screens, the widgets,
/// Control Center and Siri (their intents run in the app's process).
@MainActor
enum ConnectionService {
    struct Problem: LocalizedError {
        let message: String
        var errorDescription: String? { message }
    }

    static var vpn: VPNController { VPNController.shared }

    static func profile(_ id: String?) -> ProxyProfile? {
        let all = SharedStore.profiles
        if let id, let p = all.first(where: { $0.id == id }) { return p }
        return nil
    }

    /// The proxy to use: the selected one, else the best scored one.
    static func currentProfile() -> ProxyProfile? {
        if let p = profile(SharedStore.selectedId) { return p }
        let stats = SharedStore.stats
        return SharedStore.profiles.max { a, b in
            (Scoring.score(stats[a.id]?.results ?? []).value ?? -1) < (Scoring.score(stats[b.id]?.results ?? []).value ?? -1)
        }
    }

    /// The tunnel settings for a proxy, with the username filled in ({session}, {country}, {city}).
    static func tunnelConfig(for p: ProxyProfile) throws -> TunnelConfig {
        var session: Int? = nil
        if p.usesSession {
            var sessions = SharedStore.sessions
            sessions[p.id] = Username.currentSession(sessions[p.id], start: p.sessionStart, end: p.sessionEnd)
            session = sessions[p.id]
            SharedStore.sessions = sessions
        }
        do {
            return try TunnelConfig.make(p, session: session, rules: SharedStore.rules, apiBase: SharedStore.tokens.apiBase)
        } catch {
            throw Problem(message: "\(p.displayName): \(error.localizedDescription)")
        }
    }

    static func connect(_ id: String? = nil) async throws {
        guard let p = id.flatMap(profile) ?? currentProfile() else {
            throw Problem(message: "No proxies yet. Ask your admin to add one for you.")
        }
        SharedStore.selectedId = p.id
        SharedStore.tunnelConfig = try tunnelConfig(for: p)
        if vpn.isOn {
            await vpn.send("reload")
        } else {
            try await vpn.connect()
        }
        changed()
    }

    static func disconnect() {
        vpn.disconnect()
        changed()
    }

    /// Picks a proxy; when connected, the tunnel switches to it right away.
    static func select(_ id: String) async throws {
        SharedStore.selectedId = id
        if vpn.isOn { try await connect(id) } else { changed() }
    }

    /// Next {session} of the current proxy: a new exit IP.
    static func newIP() async throws {
        guard let p = currentProfile() else { return }
        guard p.usesSession else { throw Problem(message: "This proxy has no {session} in its username, so it can't get a new IP.") }
        var sessions = SharedStore.sessions
        sessions[p.id] = Username.nextSession(sessions[p.id], start: p.sessionStart, end: p.sessionEnd)
        SharedStore.sessions = sessions
        // Connected: switch now. Off: the next connect or check uses the new session.
        if vpn.isOn { try await connect(p.id) } else { changed() }
        SharedStore.queue("app", log: LogEntry(event: "new_session", profile: p.displayName, profileId: p.id, detail: "session \(sessions[p.id] ?? 0)"))
    }

    /// Re-sends the tunnel settings after the admin changed which sites use the proxy.
    static func rulesChanged() async {
        guard vpn.isOn, let p = currentProfile(), let cfg = try? tunnelConfig(for: p) else { return }
        SharedStore.tunnelConfig = cfg
        await vpn.send("reload")
    }

    /// Widgets and the Live Activity follow the new state.
    static func changed() {
        WidgetCenter.shared.reloadAllTimelines()
        LiveActivityController.update()
    }
}
