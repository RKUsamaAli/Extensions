import SwiftUI

@main
struct ProxyDeckApp: App {
    @StateObject private var model = AppModel()
    @Environment(\.scenePhase) private var phase

    init() {
        // UI tests start from a signed-out app.
        if AppConfig.isUITest, ProcessInfo.processInfo.arguments.contains("-reset") {
            SharedStore.clearAccount()
            var t = SharedStore.tokens
            t.apiBase = ""
            SharedStore.tokens = t
        }
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(model)
                .environmentObject(model.vpn)
                .task { await model.appeared() }
                .task {
                    // Pick up server changes (site rules, new proxies) while the app stays open.
                    while !Task.isCancelled {
                        try? await Task.sleep(for: .seconds(300))
                        if phase == .active { await model.refresh(force: false) }
                    }
                }
                .onChange(of: phase) { _, now in
                    if now == .active { Task { await model.appeared() } }
                }
        }
    }
}

struct RootView: View {
    @EnvironmentObject var model: AppModel

    var body: some View {
        if model.signedIn {
            HomeView()
        } else {
            SignInView()
        }
    }
}
