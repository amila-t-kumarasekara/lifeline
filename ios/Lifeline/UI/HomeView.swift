import SwiftUI

let levelColor: [Level: Color] = [.SAFE: Color(red: 0.09, green: 0.64, blue: 0.29), .WATCH: Color(red: 0.92, green: 0.70, blue: 0.03),
                                  .WARNING: Color(red: 0.98, green: 0.45, blue: 0.09), .DANGER: Color(red: 0.86, green: 0.15, blue: 0.15)]

func fmtTime(_ t: Int64) -> String {
    let f = DateFormatter(); f.dateFormat = "HH:mm"; f.timeZone = TimeZone(identifier: "Asia/Colombo")
    return f.string(from: Date(timeIntervalSince1970: Double(t) / 1000))
}
func fmtDur(_ m: Int64) -> String { let a = abs(m); return a >= 60 ? "\(a / 60)h \(String(format: "%02d", a % 60))m" : "\(a)m" }

struct SourceBadge: View {
    var source: Source; var ms: Int? = nil
    var body: some View {
        let (bg, fg, label): (Color, Color, String) = switch source {
        case .on_device: (Color(red: 0.02, green: 0.18, blue: 0.09), Color(red: 0.29, green: 0.87, blue: 0.5), "on-device")
        case .cloud: (Color(red: 0.09, green: 0.15, blue: 0.33), Color(red: 0.58, green: 0.77, blue: 0.99), "cloud")
        case .rules: (Color(white: 0.16), Color(white: 0.83), "no AI")
        }
        Text(label + (ms.map { " · \($0) ms" } ?? "")).font(.caption.bold()).foregroundStyle(fg).padding(.horizontal, 8).padding(.vertical, 2).background(bg, in: Capsule())
    }
}

struct RootView: View {
    @EnvironmentObject var store: Store
    @State private var screen = "home"
    var body: some View {
        if !store.onboarded { OnboardingView() }
        else {
            switch screen {
            case "sos": SosView { screen = "home" }
            case "settings": SettingsView { screen = "home" }
            default: HomeView(onSos: { screen = "sos" }, onSettings: { screen = "settings" })
            }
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
                    HStack {
                        Text("Lifeline").font(.title2.bold())
                        Spacer()
                        Text(store.online ? "online" : "offline").font(.caption.bold()).padding(.horizontal, 8).padding(.vertical, 2)
                            .background(store.online ? Color.green.opacity(0.2) : Color.red.opacity(0.3), in: Capsule())
                        Button { onSettings() } label: { Image(systemName: "gearshape") }.accessibilityLabel(t("settings"))
                    }
                    if let pack = store.pack, let r = risk {
                        riskCard(pack, r)
                        if !steps.isEmpty {
                            VStack(alignment: .leading, spacing: 8) {
                                HStack { Text(t("guidance")).font(.headline); SourceBadge(source: stepsSource) }
                                Text(t("offline_badge")).font(.caption).foregroundStyle(.secondary)
                                ForEach(Array(steps.enumerated()), id: \.offset) { i, s in
                                    VStack(alignment: .leading) { Text("\(i + 1). \(s.1)").bold(); Text(s.2) }
                                }
                            }.padding().frame(maxWidth: .infinity, alignment: .leading).background(.thinMaterial, in: RoundedRectangle(cornerRadius: 14))
                        }
                    } else {
                        Text(t("no_event")).font(.title3).padding().frame(maxWidth: .infinity, alignment: .leading).background(.thinMaterial, in: RoundedRectangle(cornerRadius: 14))
                    }
                    Link(t("call_emergency"), destination: URL(string: "tel:117")!)
                    Text(t("not_replacement")).font(.caption).foregroundStyle(.secondary)
                    Spacer(minLength: 110)
                }.padding()
            }
            Button(action: onSos) {
                Text(t("sos")).font(.title.weight(.black)).foregroundStyle(.white).frame(width: 96, height: 96).background(Color.red, in: Circle())
            }.padding(24).accessibilityLabel(t("sos_title"))
        }
        .onAppear(perform: evaluate)
        .onReceive(timer) { _ in evaluate() }
        .onChange(of: store.pack?.version) { _, _ in evaluate() }
        .onChange(of: store.point) { _, _ in evaluate() }
        .onChange(of: store.lang) { _, _ in lastKey = ""; evaluate() }
    }

    @ViewBuilder private func riskCard(_ pack: RiskPack, _ r: RiskState) -> some View {
        let c = levelColor[r.level]!
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(t("level_\(r.level.rawValue)")).font(.title.weight(.black)).foregroundStyle(r.level == .WATCH || r.level == .WARNING ? .black : .white)
                    .padding(.horizontal, 14).padding(.vertical, 6).background(c, in: RoundedRectangle(cornerRadius: 10))
                Spacer(); Text(pack.eventName).font(.caption).foregroundStyle(.secondary)
            }
            if let e = explain { Text(e.0).font(.title2.bold()); Text(e.1).font(.body); SourceBadge(source: e.2) }
            if let lb = r.leaveBy, let m = r.minutesToLeave {
                VStack {
                    if m <= 0 { Text(t("leave_now")).font(.system(size: 40, weight: .black)) }
                    else { Text(t("leave_by")); Text(fmtTime(lb)).font(.system(size: 52, weight: .black)); Text(fmtDur(m)) }
                }.frame(maxWidth: .infinity).padding().background(m <= 0 ? Color.red : Color(white: 0.15), in: RoundedRectangle(cornerRadius: 14))
            }
            if let eta = r.etaMin { Text(eta > 0 ? "\(t("impact_in")) \(fmtDur(eta))" : t("impact_now")).foregroundStyle(.secondary) }
            if let s = r.nearestShelter {
                HStack(spacing: 12) {
                    Image(systemName: "arrow.up").font(.title.bold()).foregroundStyle(.green).rotationEffect(.degrees(s.bearingDeg))
                    VStack(alignment: .leading) {
                        Text(t("nearest_shelter")).font(.caption).foregroundStyle(.secondary)
                        Text(s.shelter.localizedName(store.lang)).bold()
                        Text(String(format: "%.1f %@ · ~%d %@", s.distanceKm, t("km"), r.travelMin ?? 0, t("min")))
                    }
                    Spacer()
                    Link("Go", destination: URL(string: "http://maps.apple.com/?daddr=\(s.shelter.lat),\(s.shelter.lng)&dirflg=w")!)
                }.padding(12).background(Color(white: 0.15), in: RoundedRectangle(cornerRadius: 14))
            }
            if r.level != .SAFE {
                HStack {
                    ForEach([(Intent.evacuating, "im_leaving"), (.staying, "im_staying"), (.at_shelter, "at_shelter")], id: \.1) { i, k in
                        Button { store.intent = i } label: { Text(t(k)).font(.footnote.bold()).frame(maxWidth: .infinity, minHeight: 52) }
                            .buttonStyle(.borderedProminent).tint(store.intent == i ? .blue : Color(white: 0.25))
                    }
                }
            }
        }.padding().overlay(RoundedRectangle(cornerRadius: 14).stroke(c, lineWidth: 3))
    }
}
