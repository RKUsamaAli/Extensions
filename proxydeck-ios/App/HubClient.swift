import Foundation
import UIKit

/// A server error with the text to show the user (same wording as the extension).
struct HubError: LocalizedError {
    let code: String
    let status: Int
    let message: String

    var errorDescription: String? { message }

    /// The server says this sign-in is over.
    var signsOut: Bool {
        ["not_signed_in", "session_expired", "subscription_expired", "account_disabled", "account_pending",
         "device_revoked", "device_limit", "no_entitlement"].contains(code)
    }

    static func message(_ code: String, _ server: String, _ extra: [String: Any]) -> String {
        let brand = AppConfig.brand
        switch code {
        case "network": return "Can't reach the server. Check your internet connection and the server address."
        case "invalid_credentials": return "Wrong username or password."
        case "access_token_expired", "session_expired", "not_signed_in": return "Your sign-in has ended. Please sign in again."
        case "account_disabled": return "Your account is disabled. Contact the admin."
        case "account_pending": return "Your account is waiting for admin approval."
        case "no_entitlement": return "Your account has no access to \(brand). Contact the admin."
        case "subscription_expired":
            if let t = extra["expiresAt"] as? Double {
                return "Your \(brand) access expired on \(Date(ms: t).formatted(date: .abbreviated, time: .omitted)). Contact the admin."
            }
            return "Your \(brand) access has expired. Contact the admin."
        case "device_limit":
            let n = (extra["maxDevices"] as? Int).map { " (\($0))" } ?? ""
            return "Device limit reached\(n). Ask the admin to remove a device."
        case "device_revoked": return "This device was removed from your account. Sign in again."
        case "update_required":
            let v = (extra["minVersion"] as? String).map { " to version \($0) or newer" } ?? ""
            return "Please update the \(brand) app\(v)."
        case "ext_disabled": return "\(brand) is switched off by the admin right now."
        case "too_many_requests":
            let s = (extra["retryAfter"] as? Int).map { " in \($0) s" } ?? " later"
            return "Too many attempts. Try again\(s)."
        default: return server.isEmpty ? "Server error (\(code))" : server
        }
    }
}

/// OrbitHub API client: the same calls as the ProxyDeck extension, signed in as an
/// "extension" client of ProxyDeck with version "x.y.z+ios".
actor HubClient {
    static let shared = HubClient()

    /// Called after the server ended the sign-in (tokens already cleared).
    var onSignedOut: (@Sendable (HubError) -> Void)?
    private var refreshing: Task<Void, Error>?

    func setOnSignedOut(_ f: @escaping @Sendable (HubError) -> Void) { onSignedOut = f }

    var signedIn: Bool { SharedStore.tokens.refreshToken != nil }

    func login(username: String, password: String, apiBase: String) async throws -> HubUser {
        var t = SharedStore.tokens
        t.apiBase = Self.normalize(apiBase)
        SharedStore.tokens = t
        let body: [String: Any] = [
            "username": username,
            "password": password,
            "client": [
                "kind": "extension",
                "ext": AppConfig.ext,
                "deviceId": SharedStore.deviceId,
                "deviceName": await Self.deviceName(),
                "version": AppConfig.clientVersion,
            ],
        ]
        let data = try await raw("POST", "/auth/login", body: body, token: nil)
        guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let access = obj["accessToken"] as? String, let refresh = obj["refreshToken"] as? String,
              let userObj = obj["user"], let userData = try? JSONSerialization.data(withJSONObject: userObj),
              let user = try? JSONDecoder().decode(HubUser.self, from: userData)
        else { throw HubError(code: "bad_response", status: 200, message: "The server sent an unexpected answer.") }
        t.refreshToken = refresh
        t.accessToken = access
        t.accessExpiresAt = obj["accessExpiresAt"] as? Double
        SharedStore.tokens = t
        return user
    }

    func logout() async {
        let t = SharedStore.tokens
        if let a = t.accessToken { _ = try? await raw("POST", "/auth/logout", body: [:], token: a) }
        clearTokens()
    }

    func clearTokens() {
        var t = SharedStore.tokens
        t.refreshToken = nil
        t.accessToken = nil
        t.accessExpiresAt = nil
        SharedStore.tokens = t
    }

    func get<T: Decodable>(_ path: String, as: T.Type) async throws -> T {
        let d = try await request("GET", path, body: nil)
        do { return try JSONDecoder().decode(T.self, from: d) } catch {
            throw HubError(code: "bad_response", status: 200, message: "The server sent an unexpected answer.")
        }
    }

    @discardableResult
    func post(_ path: String, _ body: Any) async throws -> Data {
        try await request("POST", path, body: body)
    }

    /// An authenticated call; refreshes the access token when needed and retries once.
    func request(_ method: String, _ path: String, body: Any?) async throws -> Data {
        var t = SharedStore.tokens
        guard t.refreshToken != nil else { throw HubError(code: "not_signed_in", status: 401, message: HubError.message("not_signed_in", "", [:])) }
        if t.accessToken == nil || (t.accessExpiresAt.map { $0 - Date().ms < 15_000 } ?? false) {
            try await refresh()
            t = SharedStore.tokens
        }
        do {
            return try await raw(method, path, body: body, token: t.accessToken)
        } catch let e as HubError where e.code == "access_token_expired" {
            try await refresh()
            do { return try await raw(method, path, body: body, token: SharedStore.tokens.accessToken) } catch { throw fail(error) }
        } catch {
            throw fail(error)
        }
    }

    func refresh() async throws {
        if let r = refreshing { return try await r.value }
        let task = Task { try await self.doRefresh() }
        refreshing = task
        defer { refreshing = nil }
        try await task.value
    }

    private func doRefresh() async throws {
        let t = SharedStore.tokens
        guard let rt = t.refreshToken else { throw HubError(code: "not_signed_in", status: 401, message: HubError.message("not_signed_in", "", [:])) }
        do {
            let d = try await raw("POST", "/auth/refresh", body: ["refreshToken": rt], token: nil)
            let obj = (try? JSONSerialization.jsonObject(with: d) as? [String: Any]) ?? [:]
            var n = SharedStore.tokens
            n.accessToken = obj["accessToken"] as? String
            n.accessExpiresAt = obj["accessExpiresAt"] as? Double
            SharedStore.tokens = n
        } catch let e as HubError where e.status == 401 && !e.signsOut {
            throw fail(HubError(code: "session_expired", status: 401, message: HubError.message("session_expired", "", [:])))
        } catch {
            throw fail(error)
        }
    }

    private func fail(_ err: Error) -> Error {
        if let e = err as? HubError, e.signsOut {
            clearTokens()
            onSignedOut?(e)
        }
        return err
    }

    private func raw(_ method: String, _ path: String, body: Any?, token: String?) async throws -> Data {
        let base = SharedStore.tokens.apiBase
        guard let url = URL(string: "\(base)/api/v1\(path)") else {
            throw HubError(code: "network", status: 0, message: "Enter the server address, e.g. https://hub.example.com")
        }
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20)
        req.httpMethod = method
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.setValue("\(AppConfig.ext)/\(AppConfig.clientVersion)", forHTTPHeaderField: "X-Client")
        req.setValue(SharedStore.deviceId, forHTTPHeaderField: "X-Device-Id")
        if let token { req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        if let body, method != "GET" {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try? JSONSerialization.data(withJSONObject: body)
        }
        let data: Data
        let res: URLResponse
        do {
            (data, res) = try await Self.session.data(for: req)
        } catch {
            throw HubError(code: "network", status: 0, message: HubError.message("network", "", [:]))
        }
        let status = (res as? HTTPURLResponse)?.statusCode ?? 0
        if (200..<300).contains(status) { return data }
        let obj = (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
        let code = obj["code"] as? String ?? (status == 401 ? "not_signed_in" : "http_\(status)")
        throw HubError(code: code, status: status, message: HubError.message(code, obj["message"] as? String ?? "HTTP \(status)", obj))
    }

    /// The server is reached directly, never through the user's proxy (it is on the tunnel's exception list).
    private static let session: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.waitsForConnectivity = false
        return URLSession(configuration: c)
    }()

    /// "hub.example.com/" -> "https://hub.example.com"
    static func normalize(_ s: String) -> String {
        var v = s.trimmingCharacters(in: .whitespacesAndNewlines)
        while v.hasSuffix("/") { v.removeLast() }
        if !v.isEmpty, !v.contains("://") { v = "https://" + v }
        return v
    }

    @MainActor static func deviceName() -> String {
        let d = UIDevice.current
        return "\(AppConfig.brand) app on \(d.model) (\(d.systemName) \(d.systemVersion))"
    }
}
