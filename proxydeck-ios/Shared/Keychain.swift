import Foundation
import Security

/// Secrets shared by the app and the tunnel (sign-in tokens, proxy passwords), in the App
/// Group's keychain access group. Readable after the first unlock, so the tunnel can
/// reconnect while the phone is locked.
enum Keychain {
    private static let service = "proxydeck"

    private static func base(_ key: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: key,
            kSecAttrAccessGroup as String: AppConfig.appGroup,
        ]
    }

    static func data(_ key: String) -> Data? {
        var q = base(key)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: AnyObject?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess else { return nil }
        return out as? Data
    }

    @discardableResult
    static func set(_ data: Data?, for key: String) -> Bool {
        let q = base(key)
        guard let data else {
            let s = SecItemDelete(q as CFDictionary)
            return s == errSecSuccess || s == errSecItemNotFound
        }
        let attrs: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        if SecItemUpdate(q as CFDictionary, attrs as CFDictionary) == errSecSuccess { return true }
        var add = q
        attrs.forEach { add[$0.key] = $0.value }
        return SecItemAdd(add as CFDictionary, nil) == errSecSuccess
    }

    static func get<T: Decodable>(_ type: T.Type, _ key: String) -> T? {
        guard let d = data(key) else { return nil }
        return try? JSONDecoder().decode(T.self, from: d)
    }

    @discardableResult
    static func put<T: Encodable>(_ value: T?, _ key: String) -> Bool {
        guard let value else { return set(nil, for: key) }
        return set(try? JSONEncoder().encode(value), for: key)
    }
}
