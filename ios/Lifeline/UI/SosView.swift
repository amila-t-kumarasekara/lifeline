import SwiftUI
import Speech
import AVFoundation
import MessageUI
import FirebaseRemoteConfig

@MainActor
final class SosModel: ObservableObject {
    enum Stage { case input, understanding, confirm, sent }
    let store: Store
    init(store: Store) { self.store = store }

    @Published var stage: Stage = .input
    @Published var text = ""
    @Published var photo: UIImage?
    @Published var fields = SosFields(missing: ["people", "injured", "waterLevel", "situation"])
    @Published var source: Source = .rules
    @Published var latency: Int?
    @Published var photoNote: String?
    @Published var packet = ""
    @Published var delivered = false
    @Published var status: String?
    private var createdAt: Int64 = 0

    func reset() { stage = .input; text = ""; photo = nil; fields = SosFields(missing: ["people", "injured", "waterLevel", "situation"]); packet = ""; delivered = false; status = nil; photoNote = nil }

    func understand() async {
        createdAt = store.pack?.clock.now() ?? Int64(Date().timeIntervalSince1970 * 1000)
        stage = .understanding
        let h = store.household
        let raw = text.trimmingCharacters(in: .whitespacesAndNewlines)
        var f: SosFields?
        if !raw.isEmpty && (store.onDeviceLangs.contains(store.lang) || store.online) {
            let ctx: [String: Any] = ["householdDefaults": ["people": h.people, "children": h.children, "elderly": h.elderly, "mobilityImpaired": h.mobilityImpaired]]
            if let r = await store.ai.run(.d1, context: ctx, input: raw), let c = Contract.coerceSosFields(r.json) { f = c; source = r.source; latency = r.latencyMs }
        }
        if f == nil { f = raw.isEmpty ? SosFields(missing: ["people", "injured", "waterLevel", "situation"]) : Contract.rulesExtract(raw); source = .rules; latency = nil }
        var out = Contract.withHouseholdDefaults(f!, h)
        // D2 on iOS: cloud only (no on-device image input) — skipped offline.
        if let img = photo, RemoteConfig.remoteConfig().configValue(forKey: "feature_photo").boolValue, store.online,
           let r = await store.ai.run(.d2, image: img), let wl = (r.json["waterLevel"] as? NSNumber)?.intValue {
            let w = max(0, min(4, wl))
            photoNote = "Photo: water \(store.assets.t(store.lang, "water_\(w)")) (\(r.source.rawValue))"
            if out.waterLevel == nil || w > out.waterLevel! { out.waterLevel = w; out = out.normalized() }
        }
        fields = out
        stage = .confirm
    }

    func send() async {
        guard let p = store.point else { return }
        let raw = text.trimmingCharacters(in: .whitespacesAndNewlines)
        var note = fields.landmark.map(PacketCodec.sanitizeNote) ?? ""
        if !raw.isEmpty {
            let ascii = PacketCodec.sanitizeNote(raw)
            if raw.count <= 40 && ascii == raw { note = ascii }
            else if let r = await store.ai.run(.d3, input: raw), let n = r.json["note"] as? String, !n.isEmpty { note = PacketCodec.sanitizeNote(n) }
            else if note.isEmpty { note = ascii }
        }
        let f = fields
        packet = PacketCodec.encode(Packet(kind: "R", lat: p.lat, lng: p.lng, accuracyM: store.accuracy, createdAt: createdAt, people: f.people, children: f.children,
                                           elderly: f.elderly, mobilityImpaired: f.mobilityImpaired, injured: f.injured, waterLevel: f.waterLevel, situation: f.situation, note: note))
        var withNote = f; withNote.note = note
        let id = store.createReport(eventId: store.pack?.eventId ?? "none", point: p, deviceCreatedAt: createdAt, fields: withNote, rawText: raw, packet: packet, source: source,
                                    model: source == .on_device ? "apple-foundation-models" : source == .cloud ? "gemini (cloud)" : nil, latencyMs: latency)
        stage = .sent
        store.watchReport(id) { [weak self] delivered, status in Task { @MainActor in self?.delivered = delivered; self?.status = status } }
    }
}

struct SosView: View {
    @EnvironmentObject var store: Store
    @EnvironmentObject var m: SosModel
    var onBack: () -> Void
    @State private var showCamera = false
    @State private var showSms: String?
    @StateObject private var speech = Speech()
    private func t(_ k: String) -> String { store.assets.t(store.lang, k) }
    private let waterIcon = ["🟫", "🦶", "🦵", "🧍", "🏠"]
    private let sitIcon = ["home": "🏠", "roof": "🛖", "vehicle": "🚗", "trapped": "🚪", "landslide": "⛰️", "injury": "🩹", "other": "❓"]

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                HStack(spacing: 10) {
                    CircleIconButton(systemName: "chevron.left", label: "back") { m.reset(); onBack() }
                    Text(t("sos_title")).font(.title2.weight(.bold)).tracking(-0.4).accessibilityAddTraits(.isHeader)
                    Spacer()
                    Link(destination: URL(string: "tel:117")!) {
                        Label("117", systemImage: "phone.fill").font(.subheadline.weight(.bold)).foregroundStyle(.white).padding(.horizontal, 16).padding(.vertical, 8).background(LL.danger, in: Capsule())
                    }
                }.padding(.vertical, 4)
                Group {
                    switch m.stage {
                    case .input: input
                    case .understanding:
                        VStack(spacing: 16) { ProgressView().tint(LL.primary).scaleEffect(1.3); Text(t("understanding")) }.frame(maxWidth: .infinity).padding(28).card()
                    case .confirm: confirm
                    case .sent: sent
                    }
                }.transition(.opacity)
            }
            .padding(.horizontal, 16)
            .animation(.easeOut(duration: 0.2), value: m.stage)
        }
        .background(LL.bg.ignoresSafeArea())
        .sheet(isPresented: $showCamera) { CameraPicker { m.photo = $0 } }
        .sheet(item: Binding(get: { showSms.map(SmsDraft.init) }, set: { showSms = $0?.body })) { d in
            MessageComposer(recipients: d.body == m.packet ? [store.coordNumber] : [], body: d.body)
        }
    }

    private var input: some View {
        VStack(spacing: 12) {
            Text("🎙️  \(t("hold_to_talk"))").font(.title3.weight(.bold)).frame(maxWidth: .infinity, minHeight: 132)
                .background {
                    RoundedRectangle(cornerRadius: LL.radius, style: .continuous).fill(speech.listening ? LL.danger : LL.panel2)
                    if !speech.listening { RadialGradient(colors: [LL.danger.opacity(0.16), .clear], center: .top, startRadius: 0, endRadius: 220).clipShape(RoundedRectangle(cornerRadius: LL.radius, style: .continuous)) }
                }
                .overlay(RoundedRectangle(cornerRadius: LL.radius, style: .continuous).strokeBorder(LL.danger.opacity(speech.listening ? 0 : 0.45), style: StrokeStyle(lineWidth: 1, dash: [6, 4])))
                .scaleEffect(speech.listening ? 0.98 : 1).animation(.easeOut(duration: 0.15), value: speech.listening)
                .onLongPressGesture(minimumDuration: 0.05, maximumDistance: 80, pressing: { down in
                    if down { speech.start(lang: store.lang) { m.text = ($0) } } else { speech.stop() }
                }, perform: {})
                .accessibilityAddTraits(.isButton)
            TextField(t("or_type"), text: $m.text, axis: .vertical).lineLimit(3...6).font(.title3).padding(14)
                .background(LL.panel, in: RoundedRectangle(cornerRadius: LL.radiusSm, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: LL.radiusSm, style: .continuous).stroke(LL.line2, lineWidth: 1))
            Button { showCamera = true } label: { Label("Photo" + (m.photo != nil ? " ✓" : ""), systemImage: "camera") }.buttonStyle(SecondaryButtonStyle())
            Button(m.text.isEmpty ? t("tap_form") : t("continue")) { Task { await m.understand() } }.buttonStyle(PrimaryButtonStyle())
        }
    }

    private var confirm: some View {
        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 18) {
                HStack { Text(t("check_details")).font(.headline); Spacer(); SourceBadge(source: m.source, ms: m.latency) }
                if let n = m.photoNote { Text(n).foregroundStyle(LL.muted) }
                question(t("q_people")) { ForEach([1, 2, 3, 4, 5, 6, 8, 10], id: \.self) { n in AnswerChip(label: "\(n)", on: m.fields.people == n) { m.fields.people = n; m.fields = m.fields.normalized() } } }
                question(t("q_waterLevel")) { ForEach(0..<5, id: \.self) { w in AnswerChip(label: t("water_\(w)"), icon: waterIcon[w], on: m.fields.waterLevel == w) { m.fields.waterLevel = w; m.fields = m.fields.normalized() } } }
                question(t("q_situation")) { ForEach(SITUATIONS, id: \.self) { s in AnswerChip(label: t("sit_\(s)"), icon: sitIcon[s]!, on: m.fields.situation == s) { m.fields.situation = s; m.fields = m.fields.normalized() } } }
                question(t("q_injured")) { ForEach(0..<4, id: \.self) { n in AnswerChip(label: n == 0 ? t("none") : "\(n)", on: m.fields.injured == n) { m.fields.injured = n; m.fields = m.fields.normalized() } } }
                VStack(spacing: 8) {
                    StepperRow(label: t("children"), value: Binding(get: { m.fields.children ?? 0 }, set: { m.fields.children = Swift.min(20, $0) }), compact: true)
                    StepperRow(label: t("elderly"), value: Binding(get: { m.fields.elderly ?? 0 }, set: { m.fields.elderly = Swift.min(20, $0) }), compact: true)
                    StepperRow(label: t("mobility"), value: Binding(get: { m.fields.mobilityImpaired ?? 0 }, set: { m.fields.mobilityImpaired = Swift.min(20, $0) }), compact: true)
                }
                TextField(t("q_landmark"), text: Binding(get: { m.fields.landmark ?? "" }, set: { m.fields.landmark = String($0.prefix(60)) })).padding(14)
                    .background(LL.panel2, in: RoundedRectangle(cornerRadius: LL.radiusSm, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: LL.radiusSm, style: .continuous).stroke(LL.line2, lineWidth: 1))
                if !m.fields.missing.isEmpty { Text("Still unknown: \(m.fields.missing.joined(separator: ", "))").font(.subheadline).foregroundStyle(LL.warn) }
            }.card()
            Button(t("send")) { Task { await m.send() } }.buttonStyle(PrimaryButtonStyle(color: LL.danger)).disabled(store.point == nil)
        }
    }

    private var sent: some View {
        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 10) {
                channel("\(t("channel_data")): " + (m.delivered ? "✓ \(t("delivered"))" : t("queued")), ok: m.delivered)
                // User taps Send in Messages — no auto-send.
                channel("\(t("channel_sms")): \(t("sms_ready"))", ok: true) { showSms = m.packet }
                channel(t("channel_copy"), ok: true) { UIPasteboard.general.string = m.packet }
                channel("Family: send readable message", ok: true) { showSms = (try? PacketCodec.decode(m.packet)).map(PacketCodec.humanReadable) ?? m.packet }
                if ["triaged", "assigned", "resolved"].contains(m.status ?? "") { Text("✓ \(t("help_aware"))").font(.headline).foregroundStyle(LL.goodText) }
                Text(m.packet).font(.system(.callout, design: .monospaced)).foregroundStyle(Color(hex: 0xA5F3FC)).padding(14).frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color(hex: 0x03050A), in: RoundedRectangle(cornerRadius: LL.radiusSm, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: LL.radiusSm, style: .continuous).stroke(LL.line, lineWidth: 1))
                Text("\(m.packet.count) / 160 \(t("packet_chars"))").font(.caption).foregroundStyle(LL.muted)
            }.card()
            let tips = Array((store.pack?.guidance[store.lang] ?? []).filter { $0.when.contains("WAITING") }.prefix(3))
            if !tips.isEmpty {
                VStack(alignment: .leading, spacing: 10) { ForEach(tips) { c in VStack(alignment: .leading, spacing: 2) { Text(c.title).font(.body.weight(.semibold)); Text(c.text).font(.subheadline).foregroundStyle(LL.text2) } } }.card()
            }
        }
    }

    private func channel(_ s: String, ok: Bool, action: (() -> Void)? = nil) -> some View {
        HStack(spacing: 12) {
            Circle().fill(ok ? LL.good : LL.warn).frame(width: 10, height: 10).padding(4).background((ok ? LL.good : LL.warn).opacity(0.18), in: Circle())
            Text(s).font(.subheadline); Spacer()
            if let a = action { PillButton(title: "Open", action: a) }
        }.inset(LL.panel2)
    }

    private func question<C: View>(_ label: String, @ViewBuilder _ content: () -> C) -> some View {
        VStack(alignment: .leading, spacing: 10) { Text(label).font(.subheadline.weight(.semibold)); FlowLayout(spacing: 8) { content() } }
    }
}

struct SmsDraft: Identifiable { var body: String; var id: String { body } }

/// Platform speech recognizer — on-device where the locale supports it; never the model.
@MainActor
final class Speech: ObservableObject {
    @Published var listening = false
    private let engine = AVAudioEngine()
    private var task: SFSpeechRecognitionTask?
    private var request: SFSpeechAudioBufferRecognitionRequest?

    func start(lang: String, onText: @escaping (String) -> Void) {
        SFSpeechRecognizer.requestAuthorization { _ in }
        let locale = Locale(identifier: lang == "si" ? "si-LK" : lang == "ta" ? "ta-LK" : "en-US")
        guard let rec = SFSpeechRecognizer(locale: locale), rec.isAvailable else { return }
        let req = SFSpeechAudioBufferRecognitionRequest()
        req.shouldReportPartialResults = true
        if rec.supportsOnDeviceRecognition { req.requiresOnDeviceRecognition = true }
        request = req
        try? AVAudioSession.sharedInstance().setCategory(.record, mode: .measurement)
        try? AVAudioSession.sharedInstance().setActive(true)
        let input = engine.inputNode
        input.installTap(onBus: 0, bufferSize: 1024, format: input.outputFormat(forBus: 0)) { buf, _ in req.append(buf) }
        try? engine.start()
        listening = true
        task = rec.recognitionTask(with: req) { r, _ in if let r { Task { @MainActor in onText(r.bestTranscription.formattedString) } } }
    }

    func stop() {
        engine.stop(); engine.inputNode.removeTap(onBus: 0); request?.endAudio(); listening = false
    }
}

struct MessageComposer: UIViewControllerRepresentable {
    var recipients: [String]; var body: String
    @Environment(\.dismiss) private var dismiss
    func makeCoordinator() -> Coord { Coord(dismiss: { dismiss() }) }
    func makeUIViewController(context: Context) -> UIViewController {
        guard MFMessageComposeViewController.canSendText() else {
            let a = UIAlertController(title: "SMS not available", message: body, preferredStyle: .alert)
            a.addAction(UIAlertAction(title: "Copy", style: .default) { _ in UIPasteboard.general.string = body })
            return a
        }
        let vc = MFMessageComposeViewController(); vc.recipients = recipients; vc.body = body; vc.messageComposeDelegate = context.coordinator
        return vc
    }
    func updateUIViewController(_ vc: UIViewController, context: Context) {}
    final class Coord: NSObject, MFMessageComposeViewControllerDelegate {
        let dismiss: () -> Void
        init(dismiss: @escaping () -> Void) { self.dismiss = dismiss }
        func messageComposeViewController(_ c: MFMessageComposeViewController, didFinishWith r: MessageComposeResult) { dismiss() }
    }
}

struct CameraPicker: UIViewControllerRepresentable {
    var onImage: (UIImage) -> Void
    @Environment(\.dismiss) private var dismiss
    func makeCoordinator() -> Coord { Coord(self) }
    func makeUIViewController(context: Context) -> UIImagePickerController {
        let p = UIImagePickerController()
        p.sourceType = UIImagePickerController.isSourceTypeAvailable(.camera) ? .camera : .photoLibrary
        p.delegate = context.coordinator
        return p
    }
    func updateUIViewController(_ vc: UIImagePickerController, context: Context) {}
    final class Coord: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let parent: CameraPicker
        init(_ p: CameraPicker) { parent = p }
        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            if let img = info[.originalImage] as? UIImage {
                let k = min(1, 768 / max(img.size.width, img.size.height))
                let r = UIGraphicsImageRenderer(size: CGSize(width: img.size.width * k, height: img.size.height * k)).image { _ in img.draw(in: CGRect(origin: .zero, size: CGSize(width: img.size.width * k, height: img.size.height * k))) }
                parent.onImage(r)
            }
            parent.dismiss()
        }
    }
}

/// Simple wrapping layout for answer chips.
struct FlowLayout: Layout {
    var spacing: CGFloat = 8
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let w = proposal.width ?? 360; var x: CGFloat = 0, y: CGFloat = 0, row: CGFloat = 0
        for s in subviews { let sz = s.sizeThatFits(.unspecified); if x + sz.width > w { x = 0; y += row + spacing; row = 0 }; x += sz.width + spacing; row = max(row, sz.height) }
        return CGSize(width: w, height: y + row)
    }
    func placeSubviews(in b: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = b.minX, y = b.minY, row: CGFloat = 0
        for s in subviews { let sz = s.sizeThatFits(.unspecified); if x + sz.width > b.maxX { x = b.minX; y += row + spacing; row = 0 }; s.place(at: CGPoint(x: x, y: y), proposal: .unspecified); x += sz.width + spacing; row = max(row, sz.height) }
    }
}
