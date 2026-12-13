import Foundation
@preconcurrency import NetworkExtension

/// The app's handle on the system VPN configuration ("ProxyDeck" under Settings > VPN).
@MainActor
final class VPNController: ObservableObject {
    static let shared = VPNController()

    @Published private(set) var status: NEVPNStatus = .invalid
    private var manager: NETunnelProviderManager?
    private var observer: NSObjectProtocol?

    var isOn: Bool { [.connected, .connecting, .reasserting].contains(status) }

    /// Loads the saved configuration, if the user allowed one before.
    func load() async {
        let all = (try? await Self.loadAll()) ?? []
        manager = all.first { ($0.protocolConfiguration as? NETunnelProviderProtocol)?.providerBundleIdentifier == AppConfig.tunnelBundleId } ?? all.first
        observe()
    }

    /// The configuration, created on first use. Creating it shows iOS's
    /// "ProxyDeck would like to add VPN configurations" prompt once.
    private func ensureManager() async throws -> NETunnelProviderManager {
        if manager == nil { await load() }
        let m = manager ?? NETunnelProviderManager()
        let proto = (m.protocolConfiguration as? NETunnelProviderProtocol) ?? NETunnelProviderProtocol()
        var changed = manager == nil
        if proto.providerBundleIdentifier != AppConfig.tunnelBundleId {
            proto.providerBundleIdentifier = AppConfig.tunnelBundleId
            changed = true
        }
        if proto.serverAddress != AppConfig.hubName {
            // Shown as "Server" in Settings > VPN.
            proto.serverAddress = AppConfig.hubName
            changed = true
        }
        if !m.isEnabled || m.localizedDescription != AppConfig.brand { changed = true }
        if changed {
            m.protocolConfiguration = proto
            m.localizedDescription = AppConfig.brand
            m.isEnabled = true
            try await Self.save(m)
            try await Self.reload(m)
        }
        manager = m
        observe()
        return m
    }

    func connect() async throws {
        do {
            let m = try await ensureManager()
            try m.connection.startVPNTunnel()
        } catch {
            throw VPNError(message: VPNErrors.message(error, simulator: VPNErrors.isSimulator))
        }
    }

    func disconnect() {
        manager?.connection.stopVPNTunnel()
    }

    /// Tells the running tunnel to re-read its configuration (another proxy, new IP, new rules).
    @discardableResult
    func send(_ message: String) async -> Data? {
        guard let session = manager?.connection as? NETunnelProviderSession, isOn else { return nil }
        return await withCheckedContinuation { (cont: CheckedContinuation<Data?, Never>) in
            do {
                try session.sendProviderMessage(Data(message.utf8)) { cont.resume(returning: $0) }
            } catch {
                cont.resume(returning: nil)
            }
        }
    }

    private func observe() {
        status = manager?.connection.status ?? .invalid
        guard observer == nil, let conn = manager?.connection else { return }
        observer = NotificationCenter.default.addObserver(forName: .NEVPNStatusDidChange, object: conn, queue: .main) { [weak self] _ in
            Task { @MainActor in self?.status = conn.status }
        }
    }

    // Completion-handler APIs wrapped for async/await.
    private static func loadAll() async throws -> [NETunnelProviderManager] {
        try await withCheckedThrowingContinuation { cont in
            NETunnelProviderManager.loadAllFromPreferences { list, err in
                if let err { cont.resume(throwing: err) } else { cont.resume(returning: list ?? []) }
            }
        }
    }

    private static func save(_ m: NETunnelProviderManager) async throws {
        try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
            m.saveToPreferences { err in if let err { cont.resume(throwing: err) } else { cont.resume() } }
        }
    }

    private static func reload(_ m: NETunnelProviderManager) async throws {
        try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
            m.loadFromPreferences { err in if let err { cont.resume(throwing: err) } else { cont.resume() } }
        }
    }
}
