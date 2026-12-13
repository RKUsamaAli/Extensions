import Foundation
import Network
import NetworkExtension
import UserNotifications

/// The "VPN" iOS shows in Settings and the status bar. It doesn't carry any IP packets:
/// it only installs proxy settings that point web traffic at the local proxy
/// (LocalProxyServer), which forwards it to the user's proxy with the login.
///  - every site:        matchDomains [""] (all), minus the sites that skip the proxy
///  - only these sites:  matchDomains = the list (+ the IP check services)
/// The OrbitHub server and local names always connect directly.
final class PacketTunnelProvider: NEPacketTunnelProvider, LocalProxyEvents {
    private var server: LocalProxyServer?
    private var config: TunnelConfig?
    private let pathMonitor = NWPathMonitor()
    private var online = true
    private var checkLoop: Task<Void, Never>?
    private var checking = false
    private var loginRefusals: [Date] = []
    private var lastFailureRecorded = Date.distantPast
    private var lastNotified: [String: Date] = [:]
    private let stateLock = NSLock()

    // MARK: lifecycle

    override func startTunnel(options: [String: NSObject]?, completionHandler: @escaping (Error?) -> Void) {
        guard let cfg = SharedStore.tunnelConfig else {
            completionHandler(TunnelError("Open \(AppConfig.brand) and choose a proxy first."))
            return
        }
        config = cfg
        pathMonitor.pathUpdateHandler = { [weak self] path in self?.online = path.status == .satisfied }
        pathMonitor.start(queue: DispatchQueue(label: "proxydeck.path"))

        let srv = LocalProxyServer(port: AppConfig.localProxyPort, upstream: cfg.upstream)
        srv.events = self
        do {
            try srv.start()
        } catch {
            completionHandler(TunnelError("Couldn't start the local proxy: \(error.localizedDescription)"))
            return
        }
        server = srv
        setState { $0 = TunnelState(status: .connecting, profileId: cfg.profileId, profileName: cfg.profileName) }
        setTunnelNetworkSettings(Self.networkSettings(cfg)) { [weak self] err in
            if let err {
                self?.server?.stop()
                completionHandler(err)
                return
            }
            completionHandler(nil)
            self?.log("connect", cfg, "connected to \(cfg.upstream.host):\(cfg.upstream.port) · \(cfg.rules.summary.lowercased())")
            self?.startChecks()
        }
    }

    override func stopTunnel(with reason: NEProviderStopReason, completionHandler: @escaping () -> Void) {
        checkLoop?.cancel()
        server?.stop()
        pathMonitor.cancel()
        if let cfg = config { log("disconnect", cfg, "turned off (\(reason.rawValue))") }
        setState { $0 = TunnelState(status: .off) }
        completionHandler()
    }

    override func wake() {
        // After sleep the old connections are gone; check again once the network is back.
        Task {
            try? await Task.sleep(nanoseconds: 3_000_000_000)
            await runCheck()
        }
    }

    /// Messages from the app: "reload" (switched proxy / new IP / rules changed) and "check".
    override func handleAppMessage(_ messageData: Data, completionHandler: ((Data?) -> Void)?) {
        let msg = String(data: messageData, encoding: .utf8) ?? ""
        Task {
            if msg == "reload", let cfg = SharedStore.tunnelConfig {
                let rulesChanged = cfg.rules != config?.rules || cfg.direct != config?.direct
                config = cfg
                server?.upstream = cfg.upstream
                loginRefusals = []
                setState { $0 = TunnelState(status: .connecting, profileId: cfg.profileId, profileName: cfg.profileName) }
                if rulesChanged { try? await applySettings(Self.networkSettings(cfg)) }
                log("switch", cfg, "now using \(cfg.upstream.host):\(cfg.upstream.port)")
            }
            await runCheck()
            completionHandler?(try? JSONEncoder().encode(SharedStore.tunnelState))
        }
    }

    // MARK: settings

    private func applySettings(_ settings: NEPacketTunnelNetworkSettings) async throws {
        try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
            setTunnelNetworkSettings(settings) { err in
                if let err { cont.resume(throwing: err) } else { cont.resume() }
            }
        }
    }

    static func networkSettings(_ cfg: TunnelConfig) -> NEPacketTunnelNetworkSettings {
        let s = NEPacketTunnelNetworkSettings(tunnelRemoteAddress: "127.0.0.1")
        // An address but no routes: no IP traffic enters the tunnel, only the proxy settings apply.
        let v4 = NEIPv4Settings(addresses: ["198.18.0.1"], subnetMasks: ["255.255.255.255"])
        v4.includedRoutes = []
        s.ipv4Settings = v4
        s.mtu = 1500

        let local = NEProxyServer(address: "127.0.0.1", port: Int(AppConfig.localProxyPort))
        let proxy = NEProxySettings()
        proxy.httpEnabled = true
        proxy.httpServer = local
        proxy.httpsEnabled = true
        proxy.httpsServer = local
        proxy.excludeSimpleHostnames = true
        // matchDomains: which sites use the proxy. [""] = all of them.
        proxy.matchDomains = cfg.rules.only.isEmpty ? [""] : cfg.rules.only + AppConfig.ipCheckHosts
        var exceptions = ["localhost", "*.local", "127.0.0.1", "captive.apple.com"]
        for h in cfg.direct + cfg.rules.bypass where !h.isEmpty {
            exceptions.append(h)
            exceptions.append("*.\(h)")
        }
        proxy.exceptionList = exceptions
        s.proxySettings = proxy
        return s
    }

    // MARK: checks

    private func startChecks() {
        checkLoop?.cancel()
        checkLoop = Task { [weak self] in
            await self?.runCheck()
            // Keep "Now" fresh while connected.
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 15 * 60 * 1_000_000_000)
                await self?.runCheck()
            }
        }
    }

    /// Exit IP check through the proxy; the result counts for the score (source "use").
    func runCheck() async {
        guard let cfg = config, !checking else { return }
        checking = true
        defer { checking = false }
        do {
            let r = try await ProxyTester.check(cfg.upstream)
            SharedStore.queue("tunnel", check: CheckResult(t: Date().ms, ok: true, ms: r.ms, ip: r.ip, error: nil, source: "use"), proxyId: cfg.profileId)
            setState {
                $0.status = .connected
                $0.detail = ""
                $0.exitIp = r.ip
                $0.latencyMs = r.ms
                $0.checkedAt = Date().ms
            }
        } catch UpstreamError.authRefused {
            proxyLoginRefused(force: true)
        } catch {
            // No internet at all (after sleep, in a lift...) is not a proxy failure.
            if !online {
                setState { $0.status = .error; $0.detail = "No internet connection" }
                return
            }
            recordFailure(cfg, error.localizedDescription)
            setState { $0.status = .error; $0.detail = "Couldn't connect through the proxy" }
            notify("proxy-down", "\(cfg.profileName) isn't working", "Couldn't connect through the proxy. Open \(AppConfig.brand) to pick another one.")
        }
    }

    private func recordFailure(_ cfg: TunnelConfig, _ message: String) {
        guard Date().timeIntervalSince(lastFailureRecorded) > 30 else { return }
        lastFailureRecorded = Date()
        SharedStore.queue("tunnel", check: CheckResult(t: Date().ms, ok: false, ms: nil, ip: nil, error: message, source: "use"), proxyId: cfg.profileId)
        log("proxy_error", cfg, message, level: "warn")
    }

    // MARK: LocalProxyEvents

    func proxyWorked() {
        let s = SharedStore.tunnelState
        if s.status == .connecting || (s.status == .error && s.detail != "No internet connection") {
            setState { $0.status = .connected; $0.detail = "" }
        }
    }

    func proxyLoginRefused() { proxyLoginRefused(force: false) }

    private func proxyLoginRefused(force: Bool) {
        guard let cfg = config else { return }
        let now = Date()
        loginRefusals = loginRefusals.filter { now.timeIntervalSince($0) < 60 } + [now]
        // One refusal can be a hiccup; three in a minute (or a refused IP check) is a real problem.
        guard force || loginRefusals.count >= 3 else { return }
        if SharedStore.tunnelState.status != .authFailed {
            recordFailure(cfg, "The proxy refused the login (407)")
        }
        setState { $0.status = .authFailed; $0.detail = "The proxy refused the login" }
        notify("auth", "\(cfg.profileName): login refused", "The proxy didn't accept the username or password. Ask your admin to check this proxy, or pick another one.")
    }

    func proxyFailed(_ message: String, site: String) {
        guard let cfg = config, online else { return }
        recordFailure(cfg, message + (site.isEmpty ? "" : " · \(site)"))
        setState { $0.status = .error; $0.detail = "Couldn't connect through the proxy" }
    }

    // MARK: helpers

    private func setState(_ change: (inout TunnelState) -> Void) {
        stateLock.lock()
        var s = SharedStore.tunnelState
        let before = s
        change(&s)
        s.updatedAt = Date().ms
        SharedStore.tunnelState = s
        stateLock.unlock()
        if s.status != before.status || s.exitIp != before.exitIp {
            // Tell the app (if open) and let widgets redraw.
            CFNotificationCenterPostNotification(CFNotificationCenterGetDarwinNotifyCenter(), CFNotificationName(TunnelState.changedNotification as CFString), nil, nil, true)
        }
    }

    private func log(_ event: String, _ cfg: TunnelConfig, _ detail: String, level: String = "info") {
        SharedStore.queue("tunnel", log: LogEntry(level: level, event: event, profile: cfg.profileName, profileId: cfg.profileId, detail: detail))
    }

    /// A local notification, at most once per kind every 10 minutes.
    private func notify(_ kind: String, _ title: String, _ body: String) {
        let now = Date()
        if let last = lastNotified[kind], now.timeIntervalSince(last) < 600 { return }
        lastNotified[kind] = now
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.sound = .default
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: "proxydeck-\(kind)", content: content, trigger: nil))
    }
}

struct TunnelError: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}
