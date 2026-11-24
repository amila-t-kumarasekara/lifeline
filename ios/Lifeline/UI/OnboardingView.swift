import SwiftUI

struct OnboardingView: View {
    @EnvironmentObject var store: Store
    @State private var step = 0
    private func t(_ k: String) -> String { store.assets.t(store.lang, k) }
    private let langs = [("en", "English"), ("si", "සිංහල"), ("ta", "தமிழ்")]

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                switch step {
                case 0:
                    Text(t("lang_title")).font(.largeTitle.bold())
                    ForEach(langs, id: \.0) { code, name in big(name, store.lang == code) { store.lang = code; step = 1 } }
                case 1:
                    Text(t("household_title")).font(.largeTitle.bold())
                    stepper(t("people"), \.people, min: 1)
                    stepper(t("children"), \.children)
                    stepper(t("elderly"), \.elderly)
                    stepper(t("mobility"), \.mobilityImpaired)
                    stepper(t("pets"), \.pets)
                    big(t("continue"), true) { step = 2 }
                case 2:
                    Text(t("consent_title")).font(.largeTitle.bold())
                    Text(t("consent_body")).font(.title3)
                    big(t("consent_yes"), true) { store.consent = true; step = 3 }
                    big(t("consent_no"), false) { store.consent = false; step = 3 }
                default:
                    Text(t("prepare_title")).font(.largeTitle.bold())
                    Text(t("prepare_body")).font(.title3)
                    Text(store.ai.deviceStatusText).foregroundStyle(.secondary)
                    DemoLocationPicker()
                    big(t("continue"), true) { store.onboarded = true; store.syncProfile() }
                }
            }.padding()
        }
    }

    private func big(_ s: String, _ primary: Bool, _ a: @escaping () -> Void) -> some View {
        Button(action: a) { Text(s).font(.title2.bold()).frame(maxWidth: .infinity, minHeight: 60) }.buttonStyle(.borderedProminent).tint(primary ? .blue : Color(white: 0.25))
    }

    private func stepper(_ label: String, _ kp: WritableKeyPath<Household, Int>, min: Int = 0) -> some View {
        Stepper(value: Binding(get: { store.household[keyPath: kp] }, set: { store.household[keyPath: kp] = Swift.max(min, $0) }), in: min...30) {
            HStack { Text(label).font(.title3); Spacer(); Text("\(store.household[keyPath: kp])").font(.title2.weight(.heavy)) }
        }.padding(.vertical, 4)
    }
}

struct DemoLocationPicker: View {
    @EnvironmentObject var store: Store
    var body: some View {
        Menu {
            ForEach(Places.demo, id: \.0) { name, p in Button(name) { store.demoPoint = p } }
            Button("My GPS") { store.demoPoint = nil }
        } label: {
            Label("Demo location: " + (Places.demo.first { $0.1 == store.demoPoint }?.0 ?? "My GPS"), systemImage: "mappin.and.ellipse")
                .frame(maxWidth: .infinity, minHeight: 44)
        }.buttonStyle(.bordered)
    }
}

struct SettingsView: View {
    @EnvironmentObject var store: Store
    var onBack: () -> Void
    @State private var evalResult = ""
    @State private var running = false
    private func t(_ k: String) -> String { store.assets.t(store.lang, k) }

    var body: some View {
        Form {
            Section { Button("← \(t("settings"))", action: onBack) }
            Section("Language") {
                Picker("Language", selection: $store.lang) { Text("English").tag("en"); Text("සිංහල").tag("si"); Text("தமிழ்").tag("ta") }.pickerStyle(.segmented)
            }
            Section { DemoLocationPicker(); Toggle(t("consent_title"), isOn: $store.consent) }
            Section("On-device AI") { Text(store.ai.deviceStatusText).font(.footnote) }
            Section("AI eval (D1, 30 messages)") {
                Button(running ? "Running…" : "Run eval: on-device vs cloud") { Task { await runEval() } }.disabled(running)
                if !evalResult.isEmpty { Text(evalResult).font(.system(.footnote, design: .monospaced)) }
            }
            Section { Button("Household & onboarding") { store.onboarded = false } }
        }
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
