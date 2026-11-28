import SwiftUI

func fmtTime(_ t: Int64) -> String {
    let f = DateFormatter(); f.dateFormat = "HH:mm"; f.timeZone = TimeZone(identifier: "Asia/Colombo")
    return f.string(from: Date(timeIntervalSince1970: Double(t) / 1000))
}
func fmtDur(_ m: Int64) -> String { let a = abs(m); return a >= 60 ? "\(a / 60)h \(String(format: "%02d", a % 60))m" : "\(a)m" }

struct SourceBadge: View {
    var source: Source; var ms: Int? = nil
    var body: some View {
        let (fg, label): (Color, String) = switch source {
        case .on_device: (Color(hex: 0x4ADE80), "on-device")
        case .cloud: (Color(hex: 0x93C5FD), "cloud")
        case .rules: (Color(hex: 0xD4D4D8), "no AI")
        }
        DotChip(text: label + (ms.map { " · \($0) ms" } ?? ""), color: fg)
    }
}

struct RootView: View {
    @EnvironmentObject var store: Store
    @State private var screen = "home"
    var body: some View {
        if !store.onboarded { OnboardingView() }
        else {
            Group {
                switch screen {
                case "sos": SosView { screen = "home" }
                case "settings": SettingsView { screen = "home" }
                default: HomeView(onSos: { screen = "sos" }, onSettings: { screen = "settings" })
                }
            }
            .transition(.opacity)
            .animation(.easeInOut(duration: 0.2), value: screen)
        }
    }
}

struct HomeView: View {
    @EnvironmentObject var store: Store
    var onSos: () -> Void
    var onSettings: () -> Void
    @State private var risk: RiskState?
    @State private var explain: (String, String, Source)?
    @State private var steps: [(String, String, String)] = []
    @State private var stepsSource: Source = .rules
    @State private var lastKey = ""
    @State private var lastLevel: Level?
    private let timer = Timer.publish(every: 30, on: .main, in: .common).autoconnect()

    private func t(_ k: String) -> String { store.assets.t(store.lang, k) }

    /// Offline risk engine: GPS vs cached zones, no network, no model.
    private func evaluate() {
        guard let pack = store.pack, let p = store.point else { return }
        let r = Risk.evaluate(p, store.household, pack.zones, pack.shelters, now: pack.clock.now())
        risk = r
        if Risk.isEscalation(lastLevel, r.level), let m = pack.messages[store.lang] ?? pack.messages["en"] {
            store.notify("\(t("level_\(r.level.rawValue)")) · \(m.title)", m.body)
        }
        lastLevel = r.level
        store.shareLocation(level: r.level, eventTime: pack.clock.now())
        let key = "\(r.level)|\(store.lang)|\(r.zoneId ?? "")|\(pack.version)"
        if key != lastKey { lastKey = key; Task { await explainAndGuide(pack, r) } }
    }

    private func explainAndGuide(_ pack: RiskPack, _ r: RiskState) async {
        let fallback = pack.messages[store.lang] ?? pack.messages["en"]
        explain = fallback.map { ($0.title, $0.body, .rules) }
        let cards = Array((pack.guidance[store.lang] ?? pack.guidance["en"] ?? []).filter { $0.when.contains(r.level.rawValue) }.prefix(6))
        steps = cards.prefix(4).map { ($0.id, $0.title, $0.text) }; stepsSource = .rules
        guard store.onDeviceLangs.contains(store.lang) else { return } // si/ta: cloud-prepared pack text
        // D4 — explain on device first.
        let ctx: [String: Any] = ["level": r.level.rawValue, "hazard": r.hazard ?? "", "etaMin": r.etaMin ?? 0, "minutesToLeave": r.minutesToLeave ?? 0,
                                  "leaveByLocal": r.leaveBy.map(fmtTime) ?? "", "shelter": r.nearestShelter?.shelter.name ?? "", "reasons": r.reasons,
                                  "household": store.household.dict, "officialMessage": fallback?.body ?? ""]
        if let res = await store.ai.run(.d4, context: ctx, lang: "English"), let title = res.json["title"] as? String, let body = res.json["body"] as? String, !title.isEmpty {
            explain = (String(title.prefix(80)), String(body.prefix(300)), res.source)
        }
        // D5 — personalize vetted cards only.
        if !cards.isEmpty {
            let input = String(decoding: try! JSONSerialization.data(withJSONObject: cards.map { ["id": $0.id, "title": $0.title, "text": $0.text] }), as: UTF8.self)
            let sit: [String: Any] = ["level": r.level.rawValue, "hazard": r.hazard ?? "", "household": store.household.dict, "intent": store.intent.rawValue]
            if let res = await store.ai.run(.d5, context: sit, input: input) {
                let ok = Contract.filterGuidance(res.json, cards: cards)
                if !ok.isEmpty { steps = ok.map { s in (s.0, cards.first { $0.id == s.0 }!.title, s.1) }; stepsSource = res.source }
            }
        }
    }

    var body: some View {
        ZStack(alignment: .bottomTrailing) {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    HStack(spacing: 10) {
                        Brand()
                        Spacer()
                        DotChip(text: store.online ? "online" : "offline", color: store.online ? LL.goodText : Color(hex: 0xFCA5A5))
                        CircleIconButton(systemName: "gearshape", label: t("settings"), action: onSettings)
                    }.padding(.vertical, 4)
                    if let a = store.alert { alertBanner(a).transition(.move(edge: .top).combined(with: .opacity)) }
                    if let pack = store.pack, let r = risk {
                        riskCard(pack, r)
                        if !steps.isEmpty { guidance }
                    } else {
                        allClear
                    }
                    Link(destination: URL(string: "tel:117")!) { Label(t("call_emergency"), systemImage: "phone.fill") }.buttonStyle(SecondaryButtonStyle())
                    Text(t("not_replacement")).font(.caption).foregroundStyle(LL.muted).frame(maxWidth: .infinity).multilineTextAlignment(.center)
                    Spacer(minLength: 110)
                }
                .padding(.horizontal, 16)
                .animation(.spring(response: 0.4, dampingFraction: 0.85), value: store.alert?.id)
            }
            .levelGlow(levelColor(risk?.level ?? .SAFE))
            SosButton(label: t("sos"), a11y: t("sos_title"), action: onSos).padding(24)
        }
        .background(LL.bg.ignoresSafeArea())
        .onAppear(perform: evaluate)
        .onReceive(timer) { _ in evaluate() }
        .onChange(of: store.pack?.version) { _, _ in evaluate() }
        .onChange(of: store.point) { _, _ in evaluate() }
        .onChange(of: store.lang) { _, _ in lastKey = ""; evaluate() }
    }

    /// Live warning from users/{uid}/alerts (official broadcast or risk escalation).
    @ViewBuilder private func alertBanner(_ a: LiveAlert) -> some View {
        let c = levelColor(a.level)
        HStack(spacing: 0) {
            Rectangle().fill(c).frame(width: 4)
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    LevelPill(level: a.level, label: t("level_\(a.level.rawValue)"), small: true)
                    Text(a.source == "broadcast" ? "Official warning" : "Risk alert").font(.footnote).foregroundStyle(LL.muted)
                    Spacer(); Text(fmtTime(a.createdAt)).font(.footnote).monospacedDigit().foregroundStyle(LL.muted)
                }
                Text(a.title.replacingOccurrences(of: "\(a.level.rawValue) · ", with: "")).font(.headline)
                Text(a.body).font(.subheadline).foregroundStyle(LL.text2)
                HStack { Spacer(); PillButton(title: "OK") { store.dismissAlert(a.id) } }
            }.padding(16)
        }
        .background(LinearGradient(colors: [c.opacity(0.22), LL.panel], startPoint: .topLeading, endPoint: .bottomTrailing))
        .clipShape(RoundedRectangle(cornerRadius: LL.radius, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: LL.radius, style: .continuous).stroke(c.opacity(0.55), lineWidth: 1))
        .shadow(color: c.opacity(0.35), radius: 22, y: 12)
        .accessibilityElement(children: .combine).accessibilityAddTraits(.isHeader)
    }

    private func heroFill(_ l: Level) -> some ShapeStyle {
        RadialGradient(colors: [levelColor(l).opacity(0.18), LL.panel], center: .topLeading, startRadius: 0, endRadius: 420)
    }

    private var allClear: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                LevelPill(level: .SAFE, label: "✓ " + t("level_SAFE"))
                Spacer()
                Text(store.point.map { String(format: "%.3f, %.3f", $0.lat, $0.lng) } ?? "Waiting for location…").font(.footnote).monospacedDigit().foregroundStyle(LL.muted)
            }
            Text(t("no_event")).font(.title2.weight(.bold)).tracking(-0.4)
            Text("Lifeline is watching for you. You'll get a warning here, and as a notification, the moment your area is at risk.").foregroundStyle(LL.text2)
        }
        .card(border: levelColor(.SAFE).opacity(0.38), fill: heroFill(.SAFE))
    }

    private var guidance: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 8) {
                Text(t("guidance")).font(.headline); Spacer()
                DotChip(text: t("offline_badge"), color: LL.text2, fill: LL.panel2)
                SourceBadge(source: stepsSource)
            }
            ForEach(Array(steps.enumerated()), id: \.offset) { i, s in
                if i > 0 { Divider().overlay(LL.line) }
                HStack(alignment: .top, spacing: 12) {
                    Text("\(i + 1)").font(.subheadline.weight(.bold)).foregroundStyle(LL.primary2)
                        .frame(width: 30, height: 30).background(LL.primarySoft, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    VStack(alignment: .leading, spacing: 2) { Text(s.1).font(.body.weight(.semibold)); Text(s.2).font(.subheadline).foregroundStyle(LL.text2) }
                }
            }
        }.card()
    }

    @ViewBuilder private func riskCard(_ pack: RiskPack, _ r: RiskState) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                LevelPill(level: r.level, label: t("level_\(r.level.rawValue)"))
                Spacer(); Text(pack.eventName).font(.footnote).foregroundStyle(LL.muted)
            }
            if let e = explain {
                Text(e.0).font(.title2.weight(.bold)).tracking(-0.4)
                Text(e.1).foregroundStyle(LL.text2)
                SourceBadge(source: e.2)
            }
            if let lb = r.leaveBy, let m = r.minutesToLeave {
                VStack(spacing: 2) {
                    if m <= 0 { Text(t("leave_now")).font(.system(size: 38, weight: .heavy)).tracking(-1) }
                    else {
                        Eyebrow(t("leave_by"))
                        Text(fmtTime(lb)).font(.system(size: 56, weight: .heavy)).tracking(-2).monospacedDigit()
                        Text(fmtDur(m)).monospacedDigit().foregroundStyle(LL.muted)
                    }
                }
                .frame(maxWidth: .infinity).padding(.vertical, 18)
                .background(m <= 0 ? LL.danger : Color.black.opacity(0.28), in: RoundedRectangle(cornerRadius: LL.radiusSm, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: LL.radiusSm, style: .continuous).stroke(m <= 0 ? .clear : LL.line, lineWidth: 1))
            }
            if let eta = r.etaMin { Text(eta > 0 ? "\(t("impact_in")) \(fmtDur(eta))" : t("impact_now")).foregroundStyle(LL.muted) }
            if let s = r.nearestShelter {
                HStack(spacing: 14) {
                    Image(systemName: "arrow.up").font(.title2.bold()).foregroundStyle(LL.goodText).rotationEffect(.degrees(s.bearingDeg))
                        .frame(width: 48, height: 48).background(LL.good.opacity(0.12), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    VStack(alignment: .leading, spacing: 1) {
                        Eyebrow(t("nearest_shelter"))
                        Text(s.shelter.localizedName(store.lang)).font(.body.weight(.semibold))
                        Text(String(format: "%.1f %@ · ~%d %@", s.distanceKm, t("km"), r.travelMin ?? 0, t("min"))).font(.subheadline).foregroundStyle(LL.text2)
                    }
                    Spacer()
                    Link(destination: URL(string: "http://maps.apple.com/?daddr=\(s.shelter.lat),\(s.shelter.lng)&dirflg=w")!) {
                        Text("Go").font(.subheadline.weight(.semibold)).foregroundStyle(LL.text).padding(.horizontal, 16).padding(.vertical, 8).background(LL.panel3, in: Capsule())
                    }
                }.inset()
            }
            if r.level != .SAFE {
                let opts: [(Intent, String)] = [(.evacuating, "im_leaving"), (.staying, "im_staying"), (.at_shelter, "at_shelter")]
                Segmented(options: opts.map { t($0.1) }, selected: opts.firstIndex { $0.0 == store.intent }) { store.intent = opts[$0].0 }
            }
        }
        .card(border: levelColor(r.level).opacity(0.38), fill: heroFill(r.level))
        .shadow(color: levelColor(r.level).opacity(0.3), radius: 30, y: 16)
    }
}
