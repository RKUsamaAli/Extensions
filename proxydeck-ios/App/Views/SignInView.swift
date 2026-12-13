import SwiftUI

struct SignInView: View {
    @EnvironmentObject var model: AppModel
    @State private var server = SharedStore.tokens.apiBase.isEmpty ? AppConfig.defaultServer : SharedStore.tokens.apiBase
    @State private var username = ""
    @State private var password = ""
    @FocusState private var focus: Field?

    enum Field { case server, username, password }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    VStack(alignment: .leading, spacing: 6) {
                        Image(systemName: "rectangle.stack.badge.person.crop")
                            .font(.system(size: 40))
                            .foregroundStyle(.tint)
                        Text(AppConfig.brand).font(.largeTitle.bold())
                        Text("Sign in with the account your admin gave you. It is the same account as the \(AppConfig.brand) extension.")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                    .padding(.vertical, 8)
                }
                Section("\(AppConfig.hubName) server") {
                    TextField("https://hub.example.com", text: $server)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .focused($focus, equals: .server)
                }
                Section("Account") {
                    TextField("Username", text: $username)
                        .textContentType(.username)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .focused($focus, equals: .username)
                    SecureField("Password", text: $password)
                        .textContentType(.password)
                        .focused($focus, equals: .password)
                        .onSubmit(signIn)
                }
                if let err = model.signInError {
                    Section { Text(err).foregroundStyle(.red) }
                }
                Section {
                    Button(action: signIn) {
                        HStack {
                            Spacer()
                            if model.loading { ProgressView() } else { Text("Sign in").bold() }
                            Spacer()
                        }
                    }
                    .disabled(model.loading || server.isEmpty || username.isEmpty || password.isEmpty)
                }
            }
        }
    }

    private func signIn() {
        focus = nil
        Task { await model.signIn(server: server, username: username, password: password) }
    }
}
