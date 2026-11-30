import Foundation
import CoreLocation
import Network
import UserNotifications
import FirebaseAuth
import FirebaseFirestore
import FirebaseRemoteConfig
import FirebaseMessaging

/// Shared JSON bundled from /shared (prompts, schemas, guidance cards, UI strings, eval set).
final class SharedAssets {
    private static func load(_ name: String) -> [String: Any] {
        guard let url = Bundle.main.url(forResource: name, withExtension: "json"), let d = try? Data(contentsOf: url),
              let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any] else { return [:] }
        return o
    }
    lazy var strings = Self.load("strings")
    lazy var prompts = Self.load("prompts")
    lazy var schemas = Self.load("schemas")
    lazy var evalSet = Self.load("sos-eval")
    lazy var cardsJson = Self.load("cards")

    func t(_ lang: String, _ key: String) -> String {
        ((strings[lang] as? [String: String])?[key]).flatMap { $0.isEmpty ? nil : $0 } ?? (strings["en"] as? [String: String])?[key] ?? key
    }
}

enum Places {
    static let demo: [(String, LatLng)] = [
        ("Kolonnawa (Kelani flood plain)", LatLng(lat: 6.9445, lng: 79.8990)),
        ("Kelaniya", LatLng(lat: 6.9560, lng: 79.9170)),
        ("Kandy (Hantana slopes)", LatLng(lat: 7.2700, lng: 80.6300)),
        ("Colombo Fort", LatLng(lat: 6.9344, lng: 79.8428)),
        ("Jaffna (outside the path)", LatLng(lat: 9.6615, lng: 80.0255)),
    ]
}

enum Geohash {
    private static let b32 = Array("0123456789bcdefghjkmnpqrstuvwxyz")
    static func encode(_ lat: Double, _ lng: Double, _ precision: Int) -> String {
        var la = (-90.0, 90.0), lo = (-180.0, 180.0), out = "", bit = 0, ch = 0, even = true
        while out.count < precision {
            if even { let mid = (lo.0 + lo.1) / 2; if lng >= mid { ch |= 1 << (4 - bit); lo.0 = mid } else { lo.1 = mid } }
            else { let mid = (la.0 + la.1) / 2; if lat >= mid { ch |= 1 << (4 - bit); la.0 = mid } else { la.1 = mid } }
            even.toggle(); bit += 1
            if bit == 5 { out.append(b32[ch]); bit = 0; ch = 0 }
        }
        return out
    }
}

/// Firestore + device state. Firestore offline persistence queues SOS writes until signal returns.
@MainActor
final class Store: NSObject, ObservableObject, CLLocationManagerDelegate {
    let assets = SharedAssets()
    lazy var ai = HybridAI(assets: assets)
    private let defaults = UserDefaults.standard
    private let loc = CLLocationManager()
    private let monitor = NWPathMonitor()
    private var packListener: ListenerRegistration?
    private var reportListener: ListenerRegistration?
    private var alertListener: ListenerRegistration?
    private var dismissedAlerts = Set<String>()

    @Published var onboarded: Bool { didSet { defaults.set(onboarded, forKey: "onboarded") } }
    @Published var lang: String { didSet { defaults.set(lang, forKey: "lang"); syncProfile() } }
    @Published var household: Household { didSet { defaults.set(try? JSONEncoder().encode(household), forKey: "household") } }
    @Published var consent: Bool { didSet { defaults.set(consent, forKey: "consent") } }
    @Published var intent: Intent { didSet { defaults.set(intent.rawValue, forKey: "intent"); syncProfile() } }
    @Published var demoPoint: LatLng? { didSet { defaults.set(try? JSONEncoder().encode(demoPoint), forKey: "demoPoint"); if let d = demoPoint { point = d }; syncProfile() } }
    @Published var point: LatLng?
    @Published var accuracy: Double = 50
    @Published var online = true
    @Published var pack: RiskPack?
    @Published var alert: LiveAlert?

    override init() {
        onboarded = defaults.bool(forKey: "onboarded")
        lang = defaults.string(forKey: "lang") ?? "en"
        household = (defaults.data(forKey: "household")).flatMap { try? JSONDecoder().decode(Household.self, from: $0) } ?? Household()
        consent = defaults.object(forKey: "consent") as? Bool ?? true
        intent = Intent(rawValue: defaults.string(forKey: "intent") ?? "") ?? .unknown
        demoPoint = (defaults.data(forKey: "demoPoint")).flatMap { try? JSONDecoder().decode(LatLng?.self, from: $0) } ?? Places.demo[0].1
        super.init()
        point = demoPoint
        loc.delegate = self
        loc.desiredAccuracy = kCLLocationAccuracyHundredMeters
        monitor.pathUpdateHandler = { [weak self] p in Task { @MainActor in self?.online = p.status == .satisfied } }
        monitor.start(queue: .global(qos: .utility))
    }

    func start() {
        loc.requestWhenInUseAuthorization()
        loc.startUpdatingLocation()
        loc.startMonitoringSignificantLocationChanges() // background: significant changes only, no background AI
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { _, _ in }
        Task {
            // A user cached in the keychain from another backend (e.g. an emulator restarted or reached at a
            // different host) can't refresh its token, which silently stalls every Firestore read/write.
            // Only drop it when the server says the user is gone, never on a network error (offline users keep their uid).
            if let u = Auth.auth().currentUser {
                do { _ = try await u.getIDTokenResult(forcingRefresh: true) }
                catch let e as NSError where e.domain == AuthErrorDomain
                    && [AuthErrorCode.userNotFound.rawValue, AuthErrorCode.userTokenExpired.rawValue,
                        AuthErrorCode.invalidUserToken.rawValue, AuthErrorCode.userDisabled.rawValue].contains(e.code) {
                    try? Auth.auth().signOut()
                } catch { /* offline or transient: keep the cached user */ }
            }
            if Auth.auth().currentUser == nil { _ = try? await Auth.auth().signInAnonymously() }
            // Push token in parallel: a slow or unavailable FCM/APNs must never delay the profile sync, alerts or risk pack.
            Task { if let token = try? await Messaging.messaging().token() { self.addFcmToken(token) } }
            syncProfile()
            listenPack()
            listenAlerts()
        }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let l = locations.last else { return }
        Task { @MainActor in
            guard self.demoPoint == nil else { return }
            self.point = LatLng(lat: l.coordinate.latitude, lng: l.coordinate.longitude)
            self.accuracy = l.horizontalAccuracy
            self.syncProfile()
        }
    }

    // Coarse location only (geohash-6 ≈ 1 km) — enough to target a risk pack; exact GPS stays on the phone.
    private var lastSyncKey = ""
    func syncProfile() {
        guard let uid = Auth.auth().currentUser?.uid else { return }
        var d: [String: Any] = ["lang": lang, "household": household.dict, "consent": ["shareLocationInDanger": consent, "sharedAt": Int64(Date().timeIntervalSince1970 * 1000)],
                                "platform": "ios", "intent": intent.rawValue, "updatedAt": Int64(Date().timeIntervalSince1970 * 1000)]
        if let p = point { d["lastGeohash"] = Geohash.encode(p.lat, p.lng, 6); d["lastSeenAt"] = Int64(Date().timeIntervalSince1970 * 1000) }
        let key = "\(lang)|\(household)|\(consent)|\(intent)|\(d["lastGeohash"] ?? "")"
        guard key != lastSyncKey else { return }
        lastSyncKey = key
        Firestore.firestore().collection("users").document(uid).setData(d, merge: true)
    }

    func addFcmToken(_ token: String) {
        guard let uid = Auth.auth().currentUser?.uid else { return }
        Firestore.firestore().collection("users").document(uid).setData(["fcmTokens": FieldValue.arrayUnion([token])], merge: true)
    }

    private func listenPack() {
        guard let uid = Auth.auth().currentUser?.uid else { return }
        packListener?.remove()
        packListener = Firestore.firestore().collection("users").document(uid).collection("riskPack").document("current")
            .addSnapshotListener { [weak self] snap, _ in
                guard let d = snap?.data() else { return }
                Task { @MainActor in self?.pack = Store.parsePack(d) }
            }
    }

    /// Live warning inbox: Firestore snapshot listener (persistent gRPC stream) on users/{uid}/alerts.
    /// Open app → alert within ~1 s; offline → delivered as soon as the connection returns. FCM/APNs covers closed apps.
    private func listenAlerts() {
        guard let uid = Auth.auth().currentUser?.uid else { return }
        alertListener?.remove()
        alertListener = Firestore.firestore().collection("users").document(uid).collection("alerts")
            .order(by: "createdAt", descending: true).limit(to: 10)
            .addSnapshotListener { [weak self] snap, _ in
                let rows: [LiveAlert] = snap?.documents.compactMap { d in
                    let x = d.data()
                    guard let lvl = (x["level"] as? String).flatMap(Level.init(rawValue:)) else { return nil }
                    return LiveAlert(id: d.documentID, source: x["source"] as? String ?? "risk", level: lvl, title: x["title"] as? String ?? "",
                                     body: x["body"] as? String ?? "", createdAt: (x["createdAt"] as? NSNumber)?.int64Value ?? 0,
                                     seenAt: (x["seenAt"] as? NSNumber)?.int64Value)
                } ?? []
                Task { @MainActor in self?.onAlerts(rows) }
            }
    }

    private func onAlerts(_ rows: [LiveAlert]) {
        let now = Int64(Date().timeIntervalSince1970 * 1000)
        let notifiedAt = Int64(defaults.double(forKey: "alertNotifiedAt"))
        let since = max(notifiedAt, now - 6 * 3600_000) // older ones were covered by APNs
        if let a = rows.filter({ $0.createdAt > since && $0.seenAt == nil }).max(by: { $0.createdAt < $1.createdAt }) {
            defaults.set(Double(a.createdAt), forKey: "alertNotifiedAt")
            let title = a.source == "broadcast" ? "\(assets.t(lang, "level_\(a.level.rawValue)")) · \(a.title)" : a.title
            notify(title, a.body, id: a.source, urgent: a.level >= .WARNING)
        }
        alert = rows.first { $0.seenAt == nil && !dismissedAlerts.contains($0.id) && now - $0.createdAt < 24 * 3600_000 }
    }

    func dismissAlert(_ id: String) {
        dismissedAlerts.insert(id)
        if alert?.id == id { alert = nil }
        guard let uid = Auth.auth().currentUser?.uid else { return }
        Firestore.firestore().collection("users").document(uid).collection("alerts").document(id)
            .updateData(["seenAt": Int64(Date().timeIntervalSince1970 * 1000)])
    }

    static func parsePack(_ d: [String: Any]) -> RiskPack? {
        func i64(_ v: Any?) -> Int64 { (v as? NSNumber)?.int64Value ?? 0 }
        guard let eventId = d["eventId"] as? String, let lvl = (d["level"] as? String).flatMap(Level.init(rawValue:)), let c = d["clock"] as? [String: Any] else { return nil }
        let zones = (d["zones"] as? [[String: Any]] ?? []).compactMap { z -> PackZone? in
            guard let id = z["zoneId"] as? String, let l = (z["level"] as? String).flatMap(Level.init(rawValue:)), let g = z["geojson"] as? String else { return nil }
            return PackZone(zoneId: id, level: l, hazard: z["hazard"] as? String ?? "wind", geojson: g, impactAt: i64(z["impactAt"]))
        }
        let shelters = (d["shelters"] as? [[String: Any]] ?? []).map { s in
            PackShelter(id: s["id"] as? String ?? "", name: s["name"] as? String ?? "", nameSi: s["nameSi"] as? String, nameTa: s["nameTa"] as? String, lat: s["lat"] as? Double ?? 0, lng: s["lng"] as? Double ?? 0)
        }
        var guidance: [String: [GuidanceCard]] = [:]
        for (l, arr) in d["guidance"] as? [String: [[String: Any]]] ?? [:] {
            guidance[l] = arr.map { GuidanceCard(id: $0["id"] as? String ?? "", when: $0["when"] as? [String] ?? [], icon: $0["icon"] as? String ?? "", title: $0["title"] as? String ?? "", text: $0["text"] as? String ?? "") }
        }
        var messages: [String: Msg] = [:]
        for (l, m) in d["messages"] as? [String: [String: String]] ?? [:] { messages[l] = Msg(title: m["title"] ?? "", body: m["body"] ?? "") }
        return RiskPack(eventId: eventId, eventName: d["eventName"] as? String ?? "", version: Int(i64(d["version"])), level: lvl, zones: zones, shelters: shelters,
                        guidance: guidance, messages: messages,
                        clock: EventClock(realAnchor: i64(c["realAnchor"]), simAnchor: i64(c["simAnchor"]), speed: (c["speed"] as? NSNumber)?.doubleValue ?? 1, paused: c["paused"] as? Bool ?? false),
                        localizedBy: d["localizedBy"] as? String ?? "bundled")
    }

    /// Channel 1: Firestore write — queued locally while offline, delivered automatically when any signal returns.
    func createReport(eventId: String, point: LatLng, deviceCreatedAt: Int64, fields: SosFields, rawText: String, packet: String, source: Source, model: String?, latencyMs: Int?) -> String {
        let ref = Firestore.firestore().collection("reports").document()
        var raw: [String: Any] = ["packet": packet, "lang": lang]
        if !rawText.isEmpty { raw["text"] = rawText }
        var ai: [String: Any] = ["extractedBy": source.rawValue]
        if let m = model { ai["model"] = m }; if let l = latencyMs { ai["latencyMs"] = l }
        var doc: [String: Any] = ["eventId": eventId, "source": "app", "raw": raw, "fields": fields.dict,
                                  "point": GeoPoint(latitude: point.lat, longitude: point.lng), "geohash": Geohash.encode(point.lat, point.lng, 10),
                                  "accuracyM": Int(accuracy), "deviceCreatedAt": deviceCreatedAt, "ai": ai, "status": "new"]
        if let uid = Auth.auth().currentUser?.uid { doc["uid"] = uid }
        ref.setData(doc)
        return ref.documentID
    }

    func watchReport(_ id: String, _ cb: @escaping (Bool, String?) -> Void) {
        reportListener?.remove()
        reportListener = Firestore.firestore().collection("reports").document(id).addSnapshotListener(includeMetadataChanges: true) { s, _ in
            guard let s else { return }
            cb(!s.metadata.hasPendingWrites && !s.metadata.isFromCache, s.get("status") as? String)
        }
    }

    /// Precise location to responders — only with consent and only while inside a zone.
    func shareLocation(level: Level, eventTime: Int64) {
        guard consent, level != .SAFE, let uid = Auth.auth().currentUser?.uid, let p = point, let pack else { return }
        Firestore.firestore().collection("locations").document(uid).setData([
            "eventId": pack.eventId, "point": GeoPoint(latitude: p.lat, longitude: p.lng), "geohash": Geohash.encode(p.lat, p.lng, 10),
            "accuracyM": Int(accuracy), "level": level.rawValue, "intent": intent.rawValue, "updatedAt": eventTime,
            "expiresAt": Timestamp(date: Date().addingTimeInterval(14 * 24 * 3600)),
        ])
    }

    /// `id` is "risk" or "broadcast": the same identifier replaces the previous notification of that kind.
    func notify(_ title: String, _ body: String, id: String = "risk", urgent: Bool = true) {
        let c = UNMutableNotificationContent(); c.title = title; c.body = body; c.sound = .default
        if #available(iOS 15.0, *) { c.interruptionLevel = urgent ? .timeSensitive : .active }
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: id, content: c, trigger: nil))
    }

    var coordNumber: String { RemoteConfig.remoteConfig().configValue(forKey: "coord_sms_number").stringValue.nonEmpty ?? "+94770000000" }
    var onDeviceLangs: [String] { (try? JSONSerialization.jsonObject(with: Data(RemoteConfig.remoteConfig().configValue(forKey: "ondevice_langs").stringValue.utf8)) as? [String]) ?? ["en"] }
}
