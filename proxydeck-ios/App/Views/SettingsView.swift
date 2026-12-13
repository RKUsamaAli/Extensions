import SwiftUI

struct SettingsView: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var liveActivity = LiveActivityController.enabled
    @State private var confirmSignOut = false

    var body: some View {
        NavigationStack {
            List {
                Section("Account") {
                    row("Signed in as", model.user?.username ?? "–")
                    row("Server", SharedStore.tokens.apiBase)
                    if let exp = model.entitlement?.expiresAt {
                        row("Access until", Date(ms: exp).formatted(date: .abbreviated, time: .omitted))
                    }
                    Button("Sign out", role: .destructive) { confirmSignOut = true }
                        .accessibilityIdentifier("settings.signout")
                }
                Section {
                    Text(model.rules.summary)
                    if !model.rules.only.isEmpty {
                        Text(model.rules.only.joined(separator: ", ")).font(.footnote).foregroundStyle(.secondary)
                    } else if !model.rules.bypass.isEmpty {
                        Text("Skipped: " + model.rules.bypass.joined(separator: ", ")).font(.footnote).foregroundStyle(.secondary)
                    }
                } header: {
                    Text("Which sites use the proxy")
                } footer: {
                    Text("Set by your admin in \(AppConfig.hubName). Everything else connects directly.")
                }
                Section {
                    Toggle("Show on Lock Screen while connected", isOn: $liveActivity)
                        .onChange(of: liveActivity) { _, on in LiveActivityController.enabled = on }
                } header: {
                    Text("Lock Screen")
                } footer: {
                    Text("Shows the proxy, its exit IP, and Disconnect / New IP buttons on the Lock Screen and in the Dynamic Island.")
                }
                Section("Quick switching") {
                    Label("Home Screen: touch and hold an empty spot, tap Edit > Add Widget, choose \(AppConfig.brand).", systemImage: "square.grid.2x2")
                    Label("Control Center: swipe down, tap +, Add a Control, choose \(AppConfig.brand).", systemImage: "switch.2")
                    Label("Siri: \"Connect \(AppConfig.brand)\", \"New IP in \(AppConfig.brand)\", \"Switch \(AppConfig.brand) to …\".", systemImage: "mic")
                }
                .font(.subheadline)
                Section {
                    row("Version", AppConfig.version)
                }
            }
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            .confirmationDialog("Sign out of \(AppConfig.brand)?", isPresented: $confirmSignOut, titleVisibility: .visible) {
                Button("Sign out", role: .destructive) {
                    Task {
                        await model.signOut()
                        dismiss()
                    }
                }
            } message: {
                Text("The proxy is turned off on this iPhone.")
            }
        }
    }

    private func row(_ k: String, _ v: String) -> some View {
        HStack {
            Text(k).foregroundStyle(.secondary)
            Spacer()
            Text(v).multilineTextAlignment(.trailing).textSelection(.enabled)
        }
    }
}
