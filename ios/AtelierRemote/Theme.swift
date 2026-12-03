// The Mac app's look (atelier/ui/style.css tokens): dark-first panels, violet accent, the violet → pink → amber
// gradient on the main action, small uppercase labels, pill chips, 14 pt rounded cards. Light mode follows the system.

import SwiftUI

enum Theme {
    private static func dynamic(_ dark: UInt32, _ light: UInt32) -> Color {
        Color(UIColor { $0.userInterfaceStyle == .light ? UIColor(hex: light) : UIColor(hex: dark) })
    }

    static let bg = dynamic(0x0B0B0E, 0xF6F6F8)
    static let panel = dynamic(0x131318, 0xFFFFFF)
    static let panel2 = dynamic(0x1A1A21, 0xF0F0F4)
    static let border = dynamic(0x25252E, 0xE2E2EA)
    static let text = dynamic(0xECECF1, 0x15151B)
    static let muted = dynamic(0x8D8D9B, 0x6B6B78)
    static let accent = Color(UIColor(hex: 0xA78BFA))
    static let ok = Color(UIColor(hex: 0x4ADE80))
    static let err = Color(UIColor(hex: 0xF87171))
    static let gradientColors = [Color(UIColor(hex: 0x8B5CF6)), Color(UIColor(hex: 0xEC4899)), Color(UIColor(hex: 0xF5A65B))]
    static let gradient = LinearGradient(colors: gradientColors, startPoint: .topLeading, endPoint: .bottomTrailing)
    static let radius: CGFloat = 14
}

extension UIColor {
    convenience init(hex: UInt32) {
        self.init(red: CGFloat((hex >> 16) & 0xFF) / 255, green: CGFloat((hex >> 8) & 0xFF) / 255, blue: CGFloat(hex & 0xFF) / 255, alpha: 1)
    }
}

extension View {
    /// A panel like the Mac app's cards.
    func card(padding: CGFloat = 14) -> some View {
        self.padding(padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.panel, in: .rect(cornerRadius: Theme.radius))
            .overlay(RoundedRectangle(cornerRadius: Theme.radius).stroke(Theme.border))
    }

    /// An input well (prompt, text fields): the darker inner panel.
    func well() -> some View {
        self.padding(12)
            .background(Theme.panel2, in: .rect(cornerRadius: 10))
            .overlay(RoundedRectangle(cornerRadius: 10).stroke(Theme.border))
    }

    /// The page behind every screen.
    func atelierPage() -> some View {
        self.scrollContentBackground(.hidden).background(Theme.bg.ignoresSafeArea())
    }
}

/// "PROMPT", "SHAPE" … with an optional value on the right, like the Mac's field labels.
struct FieldLabel: View {
    let title: String
    var value: String?
    var body: some View {
        HStack {
            Text(title.uppercased()).font(.caption.weight(.semibold)).tracking(0.6).foregroundStyle(Theme.muted)
            Spacer()
            if let value { Text(value).font(.caption.monospacedDigit().weight(.semibold)).foregroundStyle(Theme.text) }
        }
    }
}

/// Screen title and its one-line description.
struct PageHeader: View {
    let title: String
    var subtitle: String?
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.largeTitle.bold()).foregroundStyle(Theme.text)
            if let subtitle { Text(subtitle).font(.subheadline).foregroundStyle(Theme.muted) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Pill chips: one of `options` is on.
struct Chips<Value: Hashable>: View {
    let options: [(label: String, value: Value)]
    @Binding var selection: Value

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(options, id: \.value) { option in
                    let on = option.value == selection
                    Button { selection = option.value } label: {
                        Text(option.label).font(.subheadline.weight(on ? .semibold : .regular))
                            .padding(.horizontal, 14).padding(.vertical, 8)
                            .foregroundStyle(on ? Theme.text : Theme.muted)
                            .background(on ? Theme.accent.opacity(0.18) : Theme.panel2, in: .capsule)
                            .overlay(Capsule().stroke(on ? Theme.accent.opacity(0.7) : Theme.border))
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }
}

/// The main action: the gradient button. Disabled, it is a plain panel with grey text: still readable in both
/// themes (a faded gradient with white text all but disappears on the light background).
struct GradientButton: View {
    let title: String
    let systemImage: String
    var disabled = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Label(title, systemImage: systemImage).font(.headline).foregroundStyle(disabled ? Theme.muted : .white)
                .frame(maxWidth: .infinity).padding(.vertical, 15)
                .background {
                    if disabled {
                        RoundedRectangle(cornerRadius: 12).fill(Theme.panel2).overlay(RoundedRectangle(cornerRadius: 12).stroke(Theme.border))
                    } else {
                        RoundedRectangle(cornerRadius: 12).fill(Theme.gradient)
                            .shadow(color: Color(UIColor(hex: 0xEC4899)).opacity(0.35), radius: 14, y: 6)
                    }
                }
        }
        .buttonStyle(.plain)
        .disabled(disabled)
        .animation(.easeOut(duration: 0.2), value: disabled)
    }
}

/// A labelled slider with its value on the right, like the Mac's.
struct ValueSlider: View {
    let title: String
    @Binding var value: Double
    let range: ClosedRange<Double>
    var step: Double = 1
    var format: (Double) -> String = { String(Int($0)) }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            FieldLabel(title: title, value: format(value))
            Slider(value: $value, in: range, step: step).tint(Theme.accent)
        }
    }
}

/// Int binding as Double, for sliders.
extension Binding where Value == Int {
    var asDouble: Binding<Double> { Binding<Double>(get: { Double(wrappedValue) }, set: { wrappedValue = Int($0.rounded()) }) }
}

/// Closes the keyboard, wherever the cursor is.
@MainActor func hideKeyboard() {
    UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
}

extension View {
    /// While `typing`, a Done button floats just above the keyboard; scrolling closes the keyboard too.
    /// (The system's keyboard toolbar does not show on every iOS version, so this does not rely on it.)
    func keyboardDone(_ typing: FocusState<Bool>.Binding) -> some View {
        self.scrollDismissesKeyboard(.immediately)
            .safeAreaInset(edge: .bottom) {
                if typing.wrappedValue {
                    HStack {
                        Spacer()
                        Button { typing.wrappedValue = false } label: {
                            Label("Done", systemImage: "keyboard.chevron.compact.down").font(.subheadline.weight(.semibold))
                                .padding(.horizontal, 16).padding(.vertical, 10)
                                .foregroundStyle(.white).background(Theme.gradient, in: .capsule)
                                .shadow(color: .black.opacity(0.3), radius: 8, y: 3)
                        }
                        .buttonStyle(.plain)
                    }
                    .padding(.horizontal, 16).padding(.bottom, 8)
                }
            }
    }
}
