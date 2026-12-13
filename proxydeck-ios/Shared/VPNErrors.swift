import Foundation

/// Plain words for the errors iOS gives when the VPN can't be set up or started
/// (its own texts are things like "IPC failed" or "permission denied").
enum VPNErrors {
    static func message(_ error: Error, simulator: Bool) -> String {
        if simulator { return "The VPN can't run in the Simulator. Use \(AppConfig.brand) on an iPhone or iPad to connect." }
        let e = error as NSError
        switch (e.domain, e.code) {
        case ("NEVPNErrorDomain", 5) where e.localizedDescription.lowercased().contains("permission"):
            return "\(AppConfig.brand) needs your permission to add a VPN configuration. Tap the switch again and choose Allow."
        case ("NEVPNErrorDomain", 1), ("NEVPNErrorDomain", 4), ("NEVPNErrorDomain", 6):
            return "The VPN settings are out of date. Turn the switch on again; if it keeps happening, delete \(AppConfig.brand) under Settings > General > VPN & Device Management > VPN."
        case ("NEVPNErrorDomain", 2):
            return "The \(AppConfig.brand) VPN is turned off in Settings > General > VPN & Device Management. Turn it on and try again."
        case ("NEVPNErrorDomain", 3):
            return "The VPN couldn't start. Check your internet connection and try again."
        case ("NEVPNErrorDomain", 5), ("NEConfigurationErrorDomain", _):
            return "iOS couldn't save the VPN settings. Restart your iPhone and try again."
        default:
            return "Couldn't turn on the VPN: \(e.localizedDescription)"
        }
    }

    static var isSimulator: Bool {
        #if targetEnvironment(simulator)
        return true
        #else
        return false
        #endif
    }
}

struct VPNError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}
