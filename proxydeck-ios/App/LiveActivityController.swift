import ActivityKit
import Foundation

/// Shows the proxy on the Lock Screen and in the Dynamic Island while connected
/// (iOS ends Live Activities after some hours; it comes back when the app is opened).
@MainActor
enum LiveActivityController {
    private static var activity: Activity<ProxyActivityAttributes>? { Activity<ProxyActivityAttributes>.activities.first }

    static var enabled: Bool {
        get { SharedStore.defaults.object(forKey: "liveActivity") as? Bool ?? true }
        set {
            SharedStore.defaults.set(newValue, forKey: "liveActivity")
            update()
        }
    }

    static func state() -> ProxyActivityAttributes.ContentState? {
        let t = SharedStore.tunnelState
        guard t.isOn, let id = t.profileId ?? SharedStore.selectedId else { return nil }
        let p = SharedStore.profiles.first { $0.id == id }
        let score = Scoring.score(SharedStore.stats[id]?.results ?? [])
        return .init(
            proxyName: t.profileName ?? p?.displayName ?? AppConfig.brand,
            statusText: t.statusText,
            connected: t.status == .connected,
            exitIp: t.exitIp,
            nowText: t.latencyMs.map { "Working · \(formatMs($0))" } ?? score.nowText,
            canNewIP: p?.usesSession ?? false
        )
    }

    static func update() {
        let next = enabled ? state() : nil
        Task {
            if let next {
                if let a = activity {
                    await a.update(ActivityContent(state: next, staleDate: nil))
                } else if ActivityAuthorizationInfo().areActivitiesEnabled {
                    _ = try? Activity.request(attributes: ProxyActivityAttributes(), content: ActivityContent(state: next, staleDate: nil))
                }
            } else {
                for a in Activity<ProxyActivityAttributes>.activities {
                    await a.end(nil, dismissalPolicy: .immediate)
                }
            }
        }
    }
}
