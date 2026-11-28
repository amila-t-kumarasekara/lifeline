import SwiftUI

struct OnboardingView: View {
    @EnvironmentObject var store: Store
    @State private var step = 0
    private func t(_ k: String) -> String { store.assets.t(store.lang, k) }
    private let langs = [("en", "English"), ("si", "සිංහල"), ("ta", "தமிழ்")]

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Brand().frame(maxWidth: .infinity).padding(.top, 8)
                HStack(spacing: 6) {
                    ForEach(0..<4, id: \.self) { i in Capsule().fill(i == step ? LL.primary : LL.panel3).frame(width: i == step ? 28 : 8, height: 8) }
                }.frame(maxWidth: .infinity).padding(.bottom, 8).animation(.spring(response: 0.35), value: step)
                Group {
                    switch step {
                    case 0:
                        title(t("lang_title"))
                        ForEach(langs, id: \.0) { code, name in ChoiceRow(title: name, selected: store.lang == code) { store.lang = code; step = 1 } }
                    case 1:
                        title(t("household_title"))
                        stepper(t("people"), \.people, min: 1)
                        stepper(t("children"), \.children)
                        stepper(t("elderly"), \.elderly)
                        stepper(t("mobility"), \.mobilityImpaired)
                        stepper(t("pets"), \.pets)
                        Button(t("continue")) { step = 2 }.buttonStyle(PrimaryButtonStyle()).padding(.top, 6)
                    case 2:
                        title(t("consent_title"), t("consent_body"))
                        ChoiceRow(title: t("consent_yes"), selected: store.consent) { store.consent = true; step = 3 }
                        ChoiceRow(title: t("consent_no"), selected: !store.consent) { store.consent = false; step = 3 }
                    default:
                        title(t("prepare_title"), t("prepare_body"))
                        HStack(alignment: .top, spacing: 10) {
                            Circle().fill(LL.muted).frame(width: 8, height: 8).padding(.top, 6)
                            Text(store.ai.deviceStatusText).font(.subheadline).foregroundStyle(LL.text2)
                        }.card(padding: 16)
                        DemoLocationPicker()
                        Button(t("continue")) { store.onboarded = true; store.syncProfile() }.buttonStyle(PrimaryButtonStyle()).padding(.top, 6)
                    }
                }
                .transition(.asymmetric(insertion: .opacity.combined(with: .offset(y: 10)), removal: .opacity))
                .id(step)
            }
            .padding(.horizontal, 16)
            .animation(.easeOut(duration: 0.25), value: step)
        }
        .background(LL.bg.ignoresSafeArea())
    }

    private func title(_ s: String, _ sub: String? = nil) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(s).font(.largeTitle.weight(.bold)).tracking(-0.8).accessibilityAddTraits(.isHeader)
            if let sub { Text(sub).foregroundStyle(LL.muted) }
        }.padding(.vertical, 6)
    }

    private func stepper(_ label: String, _ kp: WritableKeyPath<Household, Int>, min: Int = 0) -> some View {
        StepperRow(label: label, value: Binding(get: { store.household[keyPath: kp] }, set: { store.household[keyPath: kp] = Swift.min(30, Swift.max(min, $0)) }), min: min)
    }
}

struct DemoLocationPicker: View {
    @EnvironmentObject var store: Store
    var inGroup = false
    var body: some View {
        let label = Places.demo.first { $0.1 == store.demoPoint }?.0 ?? "My GPS"
        let menu = Menu {
            ForEach(Places.demo, id: \.0) { name, p in Button(name) { store.demoPoint = p } }
            Button("My GPS") { store.demoPoint = nil }
        } label: {
            ListRow(title: "📍 " + (inGroup ? "Location" : "Demo location"), subtitle: label, first: true) { Image(systemName: "chevron.up.chevron.down").foregroundStyle(LL.muted) }
                .contentShape(Rectangle())
        }.buttonStyle(.plain)
        if inGroup { menu } else { RowGroup { menu } }
    }
}

struct SettingsView: View {
    @EnvironmentObject var store: Store
    var onBack: () -> Void
    @State private var evalResult = ""
    @State private var running = false
    private func t(_ k: String) -> String { store.assets.t(store.lang, k) }
    private let langs = [("en", "English"), ("si", "සිංහල"), ("ta", "தமிழ்")]

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                HStack(spacing: 10) {
                    CircleIconButton(systemName: "chevron.left", label: "back", action: onBack)
                    Text(t("settings")).font(.title2.weight(.bold)).tracking(-0.4).accessibilityAddTraits(.isHeader)
                }.padding(.vertical, 4)
                Eyebrow("Language")
                Segmented(options: langs.map(\.1), selected: langs.firstIndex { $0.0 == store.lang }) { store.lang = langs[$0].0 }
                Eyebrow("Preferences").padding(.top, 6)
                RowGroup {
                    DemoLocationPicker(inGroup: true)
                    ListRow(title: "🛟 " + t("consent_title")) { Toggle("", isOn: $store.consent).labelsHidden().tint(LL.primary) }
                    Button { store.onboarded = false } label: {
                        ListRow(title: "🏠 Household & onboarding") { Image(systemName: "chevron.right").foregroundStyle(LL.muted) }.contentShape(Rectangle())
                    }.buttonStyle(.plain)
                }
                Eyebrow("On-device AI").padding(.top, 6)
                VStack(alignment: .leading, spacing: 12) {
                    Text(store.ai.deviceStatusText).font(.subheadline).foregroundStyle(LL.text2)
                    Button(running ? "Running…" : "Run eval: on-device vs cloud (D1, 30 messages)") { Task { await runEval() } }
                        .buttonStyle(SecondaryButtonStyle()).disabled(running)
                    if !evalResult.isEmpty { Text(evalResult).font(.system(.footnote, design: .monospaced)).foregroundStyle(LL.text2) }
                }.card(padding: 16)
            }.padding(.horizontal, 16)
        }
        .background(LL.bg.ignoresSafeArea())
    }

    private func runEval() async {
        running = true; defer { running = false }
        let cases = store.assets.evalSet["cases"] as? [[String: Any]] ?? []
        var rules = 0.0, dev = 0.0, cloud = 0.0, devN = 0, cloudN = 0
        var devMs: [Int] = [], cloudMs: [Int] = []
        for (i, c) in cases.enumerated() {
            let exp = c["expected"] as? [String: Any] ?? [:]; let text = c["text"] as? String ?? ""
            rules += Contract.score(exp, Contract.rulesExtract(text))
            if let r = await store.ai.run(.d1, context: ["householdDefaults": [:]], input: text, mode: .ONLY_ON_DEVICE), let f = Contract.coerceSosFields(r.json) { dev += Contract.score(exp, f); devN += 1; devMs.append(r.latencyMs) }
            if let r = await store.ai.run(.d1, context: ["householdDefaults": [:]], input: text, mode: .ONLY_IN_CLOUD), let f = Contract.coerceSosFields(r.json) { cloud += Contract.score(exp, f); cloudN += 1; cloudMs.append(r.latencyMs) }
            evalResult = "Running \(i + 1)/\(cases.count)…"
        }
        func pct(_ x: Double, _ n: Int) -> String { n == 0 ? "—" : "\(Int(100 * x / Double(n)))% (n=\(n))" }
        func p50(_ l: [Int]) -> String { l.isEmpty ? "—" : "\(l.sorted()[l.count / 2]) ms" }
        evalResult = "Rules: \(pct(rules, cases.count))\nOn-device: \(pct(dev, devN)) · p50 \(p50(devMs))\nCloud: \(pct(cloud, cloudN)) · p50 \(p50(cloudMs))"
    }
}
