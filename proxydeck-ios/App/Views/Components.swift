import SwiftUI

extension Score.Band {
    var color: Color {
        switch self {
        case .good: return .green
        case .fair: return .orange
        case .poor: return .red
        case .none: return .gray
        }
    }
}

extension ReputationLabel.Tone {
    var color: Color {
        switch self {
        case .ok: return .green
        case .warn: return .orange
        case .bad: return .red
        }
    }
}

/// The score in a coloured ring; greyed out when the last check is over 24 h old.
struct ScoreRing: View {
    let score: Score
    var size: CGFloat = 44

    var body: some View {
        ZStack {
            Circle().stroke(Color.gray.opacity(0.2), lineWidth: 4)
            Circle()
                .trim(from: 0, to: CGFloat(score.value ?? 0) / 100)
                .stroke(score.band.color, style: StrokeStyle(lineWidth: 4, lineCap: .round))
                .rotationEffect(.degrees(-90))
            Text(score.value.map(String.init) ?? "–")
                .font(.system(size: size * 0.34, weight: .bold, design: .rounded))
                .foregroundStyle(score.band.color)
        }
        .frame(width: size, height: size)
        .saturation(score.stale ? 0 : 1)
        .opacity(score.stale ? 0.5 : 1)
        .accessibilityLabel(score.value.map { "Score \($0) of 100" + (score.stale ? ", not checked recently" : "") } ?? "Not checked")
    }
}

struct Pill: View {
    let text: String
    var color: Color = .secondary

    var body: some View {
        Text(text)
            .font(.caption.weight(.semibold))
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background(color.opacity(0.15), in: Capsule())
            .foregroundStyle(color)
    }
}

struct StatusDot: View {
    let state: TunnelState

    var color: Color {
        switch state.status {
        case .connected: return .green
        case .connecting: return .orange
        case .off: return .gray
        case .error, .authFailed: return .red
        }
    }

    var body: some View {
        Circle().fill(color).frame(width: 10, height: 10)
    }
}
