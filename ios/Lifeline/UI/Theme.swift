import SwiftUI

/// Lifeline design tokens. Same values as web (styles.css) and Android (Theme.kt):
/// dark ink surfaces, hairline borders, indigo brand accent; red is reserved for DANGER and SOS.
enum LL {
    static let bg = Color(hex: 0x07090F)
    static let panel = Color(hex: 0x10141D)
    static let panel2 = Color(hex: 0x161B26)
    static let panel3 = Color(hex: 0x1D2330)
    static let line = Color.white.opacity(0.07)
    static let line2 = Color.white.opacity(0.12)
    static let text = Color(hex: 0xF1F4FA)
    static let text2 = Color(hex: 0xC3CAD8)
    static let muted = Color(hex: 0x8790A3)
    static let primary = Color(hex: 0x6E7BFF)
    static let primary2 = Color(hex: 0x8B96FF)
    static let primarySoft = Color(hex: 0x6E7BFF).opacity(0.14)
    static let violet = Color(hex: 0xA855F7)
    static let good = Color(hex: 0x22C55E)
    static let goodText = Color(hex: 0x4ADE80)
    static let warn = Color(hex: 0xF59E0B)
    static let danger = Color(hex: 0xEF4444)
    static let radius: CGFloat = 20
    static let radiusSm: CGFloat = 14
}

extension Color {
    init(hex: UInt32) { self.init(red: Double((hex >> 16) & 0xFF) / 255, green: Double((hex >> 8) & 0xFF) / 255, blue: Double(hex & 0xFF) / 255) }
}

func levelColor(_ l: Level) -> Color {
    switch l { case .SAFE: Color(hex: 0x22C55E); case .WATCH: Color(hex: 0xEAB308); case .WARNING: Color(hex: 0xF97316); case .DANGER: Color(hex: 0xEF4444) }
}
/// Text colour on a level-coloured fill (dark on yellow/orange for contrast).
func levelInk(_ l: Level) -> Color {
    switch l { case .WATCH: Color(hex: 0x1A1402); case .WARNING: Color(hex: 0x1C0D02); case .SAFE: Color(hex: 0x04130A); case .DANGER: .white }
}

// MARK: - Surfaces

struct CardStyle: ViewModifier {
    var border: Color = LL.line
    var fill: AnyShapeStyle = AnyShapeStyle(LL.panel)
    var padding: CGFloat = 20
    func body(content: Content) -> some View {
        content.padding(padding).frame(maxWidth: .infinity, alignment: .leading)
            .background(fill, in: RoundedRectangle(cornerRadius: LL.radius, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: LL.radius, style: .continuous).stroke(border, lineWidth: 1))
    }
}

extension View {
    func card(border: Color = LL.line, padding: CGFloat = 20) -> some View { modifier(CardStyle(border: border, padding: padding)) }
    func card<S: ShapeStyle>(border: Color, fill: S, padding: CGFloat = 20) -> some View { modifier(CardStyle(border: border, fill: AnyShapeStyle(fill), padding: padding)) }
    /// Inset row inside a card (shelter, countdown, channels).
    func inset(_ fill: Color = Color.black.opacity(0.28)) -> some View {
        self.padding(14).frame(maxWidth: .infinity, alignment: .leading)
            .background(fill, in: RoundedRectangle(cornerRadius: LL.radiusSm, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: LL.radiusSm, style: .continuous).stroke(LL.line, lineWidth: 1))
    }
    /// Soft level-tinted glow at the top of a screen.
    func levelGlow(_ c: Color) -> some View {
        background(alignment: .top) {
            RadialGradient(colors: [c.opacity(0.26), .clear], center: .top, startRadius: 0, endRadius: 420)
                .frame(height: 520).offset(y: -80).ignoresSafeArea().allowsHitTesting(false)
                .animation(.easeInOut(duration: 0.6), value: c)
        }
    }
}

// MARK: - Brand

struct BrandMark: View {
    var size: CGFloat = 32
    var body: some View {
        RoundedRectangle(cornerRadius: size * 0.31, style: .continuous)
            .fill(LinearGradient(colors: [LL.primary, LL.violet], startPoint: .topLeading, endPoint: .bottomTrailing))
            .frame(width: size, height: size)
            .overlay(PulseLine().stroke(.white, style: StrokeStyle(lineWidth: size * 0.075, lineCap: .round, lineJoin: .round)).padding(size * 0.22))
            .shadow(color: LL.primary.opacity(0.5), radius: 8, y: 4)
            .accessibilityHidden(true)
    }
}

struct PulseLine: Shape {
    func path(in r: CGRect) -> Path {
        var p = Path()
        p.move(to: CGPoint(x: r.minX, y: r.midY)); p.addLine(to: CGPoint(x: r.minX + r.width * 0.2, y: r.midY))
        p.addLine(to: CGPoint(x: r.minX + r.width * 0.32, y: r.minY + r.height * 0.2)); p.addLine(to: CGPoint(x: r.minX + r.width * 0.52, y: r.minY + r.height * 0.8))
        p.addLine(to: CGPoint(x: r.minX + r.width * 0.64, y: r.midY)); p.addLine(to: CGPoint(x: r.maxX, y: r.midY))
        return p
    }
}

struct Brand: View {
    var body: some View { HStack(spacing: 10) { BrandMark(); Text("Lifeline").font(.headline.weight(.heavy)).tracking(-0.3) } }
}

// MARK: - Small parts

struct DotChip: View {
    var text: String; var color: Color; var fill: Color? = nil
    var body: some View {
        HStack(spacing: 6) { Circle().fill(color).frame(width: 7, height: 7); Text(text).font(.caption.weight(.semibold)).foregroundStyle(color) }
            .padding(.horizontal, 10).padding(.vertical, 4).background(fill ?? color.opacity(0.13), in: Capsule())
    }
}

struct LevelPill: View {
    var level: Level; var label: String; var small = false
    @State private var blink = false
    var body: some View {
        HStack(spacing: 8) {
            Text(label.uppercased()).font(.system(size: small ? 12 : 16, weight: .heavy)).tracking(1)
            if level == .DANGER {
                Circle().fill(.white).frame(width: 8, height: 8).opacity(blink ? 0.25 : 1)
                    .onAppear { withAnimation(.easeInOut(duration: 0.6).repeatForever()) { blink = true } }
            }
        }
        .foregroundStyle(levelInk(level)).padding(.horizontal, small ? 10 : 14).padding(.vertical, small ? 4 : 7)
        .background(levelColor(level), in: Capsule())
    }
}

struct Eyebrow: View {
    var text: String
    init(_ t: String) { text = t }
    var body: some View { Text(text.uppercased()).font(.caption2.weight(.semibold)).tracking(0.9).foregroundStyle(LL.muted) }
}

struct PillButton: View {
    var title: String; var fill: Color = LL.panel3; var fg: Color = LL.text; var action: () -> Void
    var body: some View {
        Button(action: action) { Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(fg).padding(.horizontal, 16).padding(.vertical, 8).background(fill, in: Capsule()) }
            .buttonStyle(.plain)
    }
}

// MARK: - Buttons

struct PrimaryButtonStyle: ButtonStyle {
    var color: Color = LL.primary
    @Environment(\.isEnabled) private var enabled
    func makeBody(configuration c: Configuration) -> some View {
        c.label.font(.system(size: 17, weight: .semibold)).foregroundStyle(.white)
            .frame(maxWidth: .infinity, minHeight: 58)
            .background(color.opacity(enabled ? 1 : 0.35), in: RoundedRectangle(cornerRadius: LL.radiusSm, style: .continuous))
            .shadow(color: color.opacity(enabled ? 0.45 : 0), radius: 14, y: 8)
            .scaleEffect(c.isPressed ? 0.98 : 1).animation(.easeOut(duration: 0.12), value: c.isPressed)
    }
}

struct SecondaryButtonStyle: ButtonStyle {
    func makeBody(configuration c: Configuration) -> some View {
        c.label.font(.system(size: 16, weight: .semibold)).foregroundStyle(LL.text)
            .frame(maxWidth: .infinity, minHeight: 54)
            .background(c.isPressed ? LL.panel3 : LL.panel2, in: RoundedRectangle(cornerRadius: LL.radiusSm, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: LL.radiusSm, style: .continuous).stroke(LL.line2, lineWidth: 1))
            .scaleEffect(c.isPressed ? 0.98 : 1).animation(.easeOut(duration: 0.12), value: c.isPressed)
    }
}

/// Radio-style choice row (language, consent).
struct ChoiceRow: View {
    var title: String; var selected: Bool; var action: () -> Void
    var body: some View {
        Button(action: action) {
            HStack {
                Text(title).font(.system(size: 17, weight: .semibold)).foregroundStyle(LL.text)
                Spacer()
                ZStack {
                    Circle().stroke(selected ? LL.primary : LL.line2, lineWidth: 2).frame(width: 22, height: 22)
                    if selected { Circle().fill(LL.primary).frame(width: 12, height: 12) }
                }
            }
            .padding(.horizontal, 18).frame(minHeight: 60)
            .background(selected ? LL.primarySoft : LL.panel, in: RoundedRectangle(cornerRadius: LL.radiusSm, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: LL.radiusSm, style: .continuous).stroke(selected ? LL.primary : LL.line, lineWidth: 1))
        }
        .buttonStyle(.plain).accessibilityAddTraits(selected ? .isSelected : [])
    }
}

/// Segmented control (intent: leaving / staying / at shelter).
struct Segmented: View {
    var options: [String]; var selected: Int?; var onSelect: (Int) -> Void
    @Namespace private var ns
    var body: some View {
        HStack(spacing: 4) {
            ForEach(Array(options.enumerated()), id: \.offset) { i, label in
                Button { withAnimation(.spring(response: 0.3, dampingFraction: 0.85)) { onSelect(i) } } label: {
                    Text(label).font(.footnote.weight(.semibold)).multilineTextAlignment(.center)
                        .foregroundStyle(selected == i ? LL.text : LL.text2)
                        .frame(maxWidth: .infinity, minHeight: 48)
                        .background {
                            if selected == i { RoundedRectangle(cornerRadius: 12, style: .continuous).fill(LL.panel3).matchedGeometryEffect(id: "seg", in: ns) }
                        }
                }
                .buttonStyle(.plain).accessibilityAddTraits(selected == i ? .isSelected : [])
            }
        }
        .padding(4)
        .background(Color.black.opacity(0.3), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(LL.line, lineWidth: 1))
    }
}

/// Stepper row: label + − value +.
struct StepperRow: View {
    var label: String; @Binding var value: Int; var min = 0; var compact = false
    var body: some View {
        HStack(spacing: 6) {
            Text(label).font(compact ? .subheadline : .body).foregroundStyle(LL.text)
            Spacer()
            stepButton("minus", "fewer \(label)") { value = Swift.max(min, value - 1) }
            Text("\(value)").font(.title3.weight(.bold)).monospacedDigit().frame(width: 44)
            stepButton("plus", "more \(label)") { value += 1 }
        }
        .padding(.horizontal, 16).padding(.vertical, 8)
        .background(LL.panel, in: RoundedRectangle(cornerRadius: LL.radiusSm, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: LL.radiusSm, style: .continuous).stroke(LL.line, lineWidth: 1))
        .accessibilityElement(children: .combine)
        .accessibilityAdjustableAction { d in if d == .increment { value += 1 } else { value = Swift.max(min, value - 1) } }
    }
    private func stepButton(_ icon: String, _ label: String, _ a: @escaping () -> Void) -> some View {
        Button(action: a) {
            Image(systemName: icon).font(.system(size: 15, weight: .semibold)).foregroundStyle(LL.text)
                .frame(width: compact ? 38 : 46, height: compact ? 38 : 46)
                .background(LL.panel2, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(LL.line, lineWidth: 1))
        }.buttonStyle(.plain).accessibilityLabel(label)
    }
}

/// Grouped list (settings).
struct RowGroup<C: View>: View {
    @ViewBuilder var content: C
    var body: some View {
        VStack(spacing: 0) { content }
            .background(LL.panel, in: RoundedRectangle(cornerRadius: LL.radius, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: LL.radius, style: .continuous).stroke(LL.line, lineWidth: 1))
    }
}

struct ListRow<T: View>: View {
    var title: String; var subtitle: String? = nil; var first = false
    @ViewBuilder var trailing: T
    var body: some View {
        VStack(spacing: 0) {
            if !first { Divider().overlay(LL.line) }
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).foregroundStyle(LL.text)
                    if let s = subtitle { Text(s).font(.footnote).foregroundStyle(LL.muted) }
                }
                Spacer(); trailing
            }.padding(.horizontal, 16).padding(.vertical, 10).frame(minHeight: 56)
        }
    }
}

/// SOS button with a breathing halo ring.
struct SosButton: View {
    var label: String; var a11y: String; var action: () -> Void
    @State private var pulse = false
    var body: some View {
        Button(action: action) {
            Text(label).font(.system(size: 22, weight: .black)).tracking(1).foregroundStyle(.white)
                .frame(width: 84, height: 84)
                .background(RadialGradient(colors: [Color(hex: 0xFF6B6B), Color(hex: 0xDC2626)], center: UnitPoint(x: 0.35, y: 0.3), startRadius: 0, endRadius: 60), in: Circle())
                .shadow(color: LL.danger.opacity(0.7), radius: 18, y: 10)
                .background(Circle().stroke(LL.danger.opacity(0.7), lineWidth: 2).scaleEffect(pulse ? 1.45 : 1).opacity(pulse ? 0 : 0.9))
        }
        .buttonStyle(.plain).accessibilityLabel(a11y)
        .onAppear { withAnimation(.easeOut(duration: 2.2).repeatForever(autoreverses: false)) { pulse = true } }
    }
}

/// Bottom dock holding the SOS button. It sits below the scroll view (not floating over it), so the button
/// never covers "Leave now", the shelter card or any other content, and SOS is always reachable.
struct SosDock: View {
    var label: String; var a11y: String; var action: () -> Void
    var body: some View {
        VStack(spacing: 0) {
            Rectangle().fill(LL.line).frame(height: 1)
            HStack {
                Button(action: action) { Text(a11y).font(.system(size: 17, weight: .semibold)).foregroundStyle(LL.text) }
                    .buttonStyle(.plain).accessibilityHidden(true)
                Spacer()
                SosButton(label: label, a11y: a11y, action: action)
            }
            .padding(.leading, 20).padding(.trailing, 18).padding(.vertical, 12)
        }
        .background(LL.bg.ignoresSafeArea(edges: .bottom))
    }
}

/// Answer chip (SOS confirm).
struct AnswerChip: View {
    var label: String; var icon: String? = nil; var on: Bool; var action: () -> Void
    var body: some View {
        Button(action: action) {
            VStack(spacing: 2) {
                if let i = icon { Text(i).font(.title2) }
                Text(label).font(icon == nil ? .callout.weight(.semibold) : .caption.weight(.semibold)).multilineTextAlignment(.center)
            }
            .foregroundStyle(on ? .white : LL.text)
            .padding(.horizontal, icon == nil ? 16 : 12).padding(.vertical, icon == nil ? 0 : 10)
            .frame(minWidth: icon == nil ? 52 : 84, minHeight: 48)
            .background(on ? LL.primary : LL.panel2, in: RoundedRectangle(cornerRadius: icon == nil ? 24 : LL.radiusSm, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: icon == nil ? 24 : LL.radiusSm, style: .continuous).stroke(on ? .clear : LL.line, lineWidth: 1))
        }
        .buttonStyle(.plain).accessibilityAddTraits(on ? .isSelected : [])
    }
}

struct CircleIconButton: View {
    var systemName: String; var label: String; var action: () -> Void
    var body: some View {
        Button(action: action) { Image(systemName: systemName).font(.system(size: 16, weight: .semibold)).foregroundStyle(LL.text).frame(width: 40, height: 40).background(LL.panel2, in: Circle()) }
            .buttonStyle(.plain).accessibilityLabel(label)
    }
}
