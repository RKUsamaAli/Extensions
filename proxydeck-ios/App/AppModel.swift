import Foundation
import NetworkExtension
import SwiftUI
import UserNotifications
import WidgetKit

/// Everything the screens show. The server is the source of truth (proxies, scores, the
/// sites that use the proxy); this keeps a copy in the App Group for the tunnel and widgets.
@MainActor
final class AppModel: ObservableObject {
    @Published var signedIn = SharedStore.tokens.refreshToken != nil
    @Published var user: HubUser? = SharedStore.user
    @Published var entitlement: HubEntitlement? = SharedStore.entitlement
    @Published var profiles: [ProxyProfile] = SharedStore.profiles
    @Published var stats: [String: ProxyStats] = SharedStore.stats
    @Published var ipInfo: [String: IpReputation] = SharedStore.ipInfo
    @Published var rules: RoutingRules = SharedStore.rules
    @Published var selectedId: String? = SharedStore.selectedId
    @Published var tunnel: TunnelState = SharedStore.tunnelState
    @Published var testing: Set<String> = []
    @Published var loading = false
    @Published var message: String?
    @Published var signInError: String?

    let vpn = VPNController.shared
    private var lastLoad = Date.distantPast

    init() {
        Task { await HubClient.shared.setOnSignedOut { err in Task { @MainActor in AppModel.current?.signedOut(err) } } }
        AppModel.current = self
        // The tunnel posts this when its status changes.
        CFNotificationCenterAddObserver(CFNotificationCenterGetDarwinNotifyCenter(), nil, { _, _, _, _, _ in
            Task { @MainActor in AppModel.current?.tunnelChanged() }
        }, TunnelState.changedNotification as CFString, nil, .deliverImmediately)
    }

    /// The model the Darwin notification callback talks to.
    static weak var current: AppModel?

    // MARK: derived

    func score(_ p: ProxyProfile) -> Score { Scoring.score(stats[p.id]?.results ?? []) }

    var selected: ProxyProfile? { profiles.first { $0.id == selectedId } ?? ConnectionService.currentProfile() }

    /// Best score first; never checked last.
    var sortedProfiles: [ProxyProfile] {
        profiles.sorted { a, b in
            let sa = score(a).value ?? -1, sb = score(b).value ?? -1
            return sa != sb ? sa > sb : a.displayName.localizedStandardCompare(b.displayName) == .orderedAscending
        }
    }

    func reputation(_ p: ProxyProfile) -> ReputationLabel? {
        guard let ip = score(p).lastIp else { return nil }
        return ReputationLabel(ipInfo[ip])
    }

    // MARK: lifecycle

    func appeared() async {
        await vpn.load()
        tunnelChanged()
        if let action = SharedStore.pendingAction {
            SharedStore.pendingAction = nil
            await perform(action)
        }
        if signedIn { await refresh(force: false) }
        await requestNotifications()
    }

    func tunnelChanged() {
        tunnel = SharedStore.tunnelState
        stats = SharedStore.stats
        ConnectionService.changed()
    }

    private func perform(_ action: String) async {
        if action == "disconnect" { ConnectionService.disconnect(); return }
        if action == "newip" { await run { try await ConnectionService.newIP() }; return }
        if action == "connect" { await run { try await ConnectionService.connect() }; return }
        if action.hasPrefix("switch:") { await run { try await ConnectionService.select(String(action.dropFirst(7))) } }
    }

    // MARK: sign-in

    func signIn(server: String, username: String, password: String) async {
        signInError = nil
        loading = true
        defer { loading = false }
        do {
            let u = try await HubClient.shared.login(username: username.trimmingCharacters(in: .whitespaces), password: password, apiBase: server)
            user = u
            SharedStore.user = u
            signedIn = true
            await refresh(force: true)
        } catch {
            signInError = error.localizedDescription
        }
    }

    func signOut() async {
        ConnectionService.disconnect()
        await HubClient.shared.logout()
        SharedStore.clearAccount()
        reloadFromStore()
        signedIn = false
        ConnectionService.changed()
    }

    private func signedOut(_ err: HubError) {
        ConnectionService.disconnect()
        SharedStore.clearAccount()
        reloadFromStore()
        signedIn = false
        signInError = err.localizedDescription
        ConnectionService.changed()
    }

    private func reloadFromStore() {
        user = SharedStore.user
        entitlement = SharedStore.entitlement
        profiles = SharedStore.profiles
        stats = SharedStore.stats
        ipInfo = SharedStore.ipInfo
        rules = SharedStore.rules
        selectedId = SharedStore.selectedId
        tunnel = SharedStore.tunnelState
    }

    // MARK: server data

    private struct ProxyList: Decodable { var items: [ProxyProfile] }
    private struct ChecksReply: Decodable {
        var stats: [String: ProxyStats]
        var ipInfo: [String: IpReputation]?
    }

    /// Bootstrap (access, rules), proxies and check history. Also sends what is waiting.
    func refresh(force: Bool) async {
        guard signedIn, force || Date().timeIntervalSince(lastLoad) > 60 else { return }
        lastLoad = Date()
        loading = true
        defer { loading = false }
        await flush()
        do {
            let hub = HubClient.shared
            async let boot = hub.get("/bootstrap?ext=\(AppConfig.ext)", as: Bootstrap.self)
            async let list = hub.get("/\(AppConfig.ext)/proxies", as: ProxyList.self)
            async let checks = hub.get("/\(AppConfig.ext)/checks", as: ChecksReply.self)
            let (b, l, c) = try await (boot, list, checks)
            if b.enabled == false { throw HubError(code: "ext_disabled", status: 503, message: HubError.message("ext_disabled", "", [:])) }

            user = b.user
            entitlement = b.entitlement
            SharedStore.user = b.user
            SharedStore.entitlement = b.entitlement
            let newRules = RoutingRules(bypass: b.proxyBypass ?? [], only: b.proxyMode == "only" ? (b.proxyOnly ?? []) : [])
            let rulesDiffer = newRules != SharedStore.rules
            SharedStore.rules = newRules
            rules = newRules

            profiles = l.items
            SharedStore.profiles = l.items
            if let id = selectedId, !l.items.contains(where: { $0.id == id }) {
                selectedId = nil
                SharedStore.selectedId = nil
            }
            // Keep local checks that haven't reached the server yet.
            var merged = c.stats
            for who in ["app", "tunnel"] {
                for chk in SharedStore.pendingChecks(who) {
                    var e = merged[chk.proxyId] ?? ProxyStats(results: [])
                    e.results.append(CheckResult(t: chk.t, ok: chk.ok, ms: chk.ms, ip: chk.ip, error: chk.error, source: chk.source))
                    e.results.sort { $0.t < $1.t }
                    merged[chk.proxyId] = e
                }
            }
            stats = merged
            SharedStore.stats = merged
            ipInfo = c.ipInfo ?? [:]
            SharedStore.ipInfo = ipInfo
            writeWidgetList()
            if rulesDiffer { await ConnectionService.rulesChanged() }
            ProxyDeckShortcuts.updateAppShortcutParameters()
            message = nil
        } catch let e as HubError where e.signsOut {
            // signedOut() already ran.
        } catch {
            message = error.localizedDescription
        }
    }

    /// Sends checks and logs recorded by the app and the tunnel.
    func flush() async {
        for who in ["app", "tunnel"] {
            let checks = SharedStore.pendingChecks(who)
            if !checks.isEmpty {
                let items = checks.map { c -> [String: Any] in
                    var d: [String: Any] = ["id": c.id, "proxyId": c.proxyId, "t": c.t, "ok": c.ok, "source": c.source]
                    if let ms = c.ms { d["ms"] = ms }
                    if let ip = c.ip { d["ip"] = ip }
                    if let e = c.error { d["error"] = e }
                    return d
                }
                if (try? await HubClient.shared.post("/\(AppConfig.ext)/checks", ["items": Array(items.prefix(200))])) != nil {
                    let sent = Set(checks.prefix(200).map(\.id))
                    SharedStore.setPendingChecks(who, SharedStore.pendingChecks(who).filter { !sent.contains($0.id) })
                }
            }
            let logs = SharedStore.pendingLogs(who)
            if !logs.isEmpty {
                let items = logs.prefix(200).map { l -> [String: Any] in
                    var d: [String: Any] = ["id": l.id, "t": l.t, "level": l.level, "event": l.event]
                    if let v = l.profile { d["profile"] = v }
                    if let v = l.profileId { d["profileId"] = v }
                    if let v = l.detail { d["detail"] = v }
                    return d
                }
                if (try? await HubClient.shared.post("/\(AppConfig.ext)/logs", ["items": Array(items)])) != nil {
                    let sent = Set(logs.prefix(200).map(\.id))
                    SharedStore.setPendingLogs(who, SharedStore.pendingLogs(who).filter { !sent.contains($0.id) })
                }
            }
        }
    }

    func writeWidgetList() {
        let items = sortedProfiles.prefix(12).map { p -> WidgetProxy in
            let s = score(p)
            return WidgetProxy(id: p.id, name: p.displayName, place: p.place, score: s.value, stale: s.stale, nowText: s.nowText)
        }
        SharedStore.widgetList = WidgetList(signedIn: signedIn, selectedId: selectedId, items: Array(items), rulesSummary: rules.summary)
        WidgetCenter.shared.reloadAllTimelines()
    }

    // MARK: actions

    func run(_ action: () async throws -> Void) async {
        do {
            try await action()
            message = nil
        } catch {
            message = error.localizedDescription
        }
        selectedId = SharedStore.selectedId
        tunnel = SharedStore.tunnelState
        writeWidgetList()
    }

    func toggle() async {
        if vpn.isOn { ConnectionService.disconnect() } else { await run { try await ConnectionService.connect() } }
    }

    func select(_ p: ProxyProfile) async {
        await run { try await ConnectionService.select(p.id) }
    }

    func newIP() async {
        await run { try await ConnectionService.newIP() }
    }

    /// Test: an exit IP check through each proxy, counted for its score (source "test").
    func test(_ list: [ProxyProfile]) async {
        await withTaskGroup(of: Void.self) { group in
            for p in list where !testing.contains(p.id) {
                testing.insert(p.id)
                group.addTask { await self.testOne(p) }
            }
        }
        writeWidgetList()
        await flush()
    }

    private func testOne(_ p: ProxyProfile) async {
        defer { testing.remove(p.id) }
        let result: CheckResult
        do {
            let cfg = try ConnectionService.tunnelConfig(for: p)
            let r = try await ProxyTester.check(cfg.upstream)
            result = CheckResult(t: Date().ms, ok: true, ms: r.ms, ip: r.ip, error: nil, source: "test")
        } catch {
            result = CheckResult(t: Date().ms, ok: false, ms: nil, ip: nil, error: error.localizedDescription, source: "test")
        }
        SharedStore.queue("app", check: result, proxyId: p.id)
        stats = SharedStore.stats
    }

    /// While connected: a fresh exit IP check by the tunnel ("Check now").
    func checkNow() async {
        if vpn.isOn {
            await vpn.send("check")
            tunnelChanged()
            await flush()
        } else if let p = selected {
            await test([p])
        }
    }

    private func requestNotifications() async {
        if AppConfig.isUITest { return }
        _ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])
    }
}
