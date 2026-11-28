import Foundation

// Mirrors shared/types.ts.

enum Level: String, Codable, CaseIterable, Comparable {
    case SAFE, WATCH, WARNING, DANGER
    var rank: Int { Level.allCases.firstIndex(of: self)! }
    static func < (a: Level, b: Level) -> Bool { a.rank < b.rank }
}

enum Intent: String, CaseIterable { case staying, evacuating, at_shelter, unknown }

let SITUATIONS = ["home", "roof", "vehicle", "trapped", "landslide", "injury", "other"]
let MISSING_FIELDS = ["people", "injured", "waterLevel", "situation", "landmark"]
let NEEDS = ["evacuation", "medical", "water", "food", "medication", "shelter"]

struct LatLng: Equatable, Codable { var lat: Double; var lng: Double }

struct Household: Equatable, Codable {
    var people = 3, children = 1, elderly = 1, mobilityImpaired = 1, pets = 0
    var dict: [String: Int] { ["people": people, "children": children, "elderly": elderly, "mobilityImpaired": mobilityImpaired, "pets": pets] }
}

struct SosFields: Equatable {
    var people: Int?, children: Int?, elderly: Int?, mobilityImpaired: Int?, injured: Int?, waterLevel: Int?
    var situation: String?, landmark: String?
    var needs: [String] = []
    var missing: [String] = []
    var note: String?

    func value(_ f: String) -> Any? {
        switch f {
        case "people": return people; case "children": return children; case "elderly": return elderly
        case "mobilityImpaired": return mobilityImpaired; case "injured": return injured; case "waterLevel": return waterLevel
        case "situation": return situation; case "landmark": return landmark; default: return nil
        }
    }
    func normalized() -> SosFields { var c = self; c.missing = MISSING_FIELDS.filter { $0 != "landmark" && c.value($0) == nil }; return c }

    var dict: [String: Any] {
        var d: [String: Any] = ["missing": missing]
        if let v = people { d["people"] = v }; if let v = children { d["children"] = v }; if let v = elderly { d["elderly"] = v }
        if let v = mobilityImpaired { d["mobilityImpaired"] = v }; if let v = injured { d["injured"] = v }; if let v = waterLevel { d["waterLevel"] = v }
        if let v = situation { d["situation"] = v }; if let v = landmark { d["landmark"] = v }; if !needs.isEmpty { d["needs"] = needs }
        if let v = note { d["note"] = v }
        return d
    }
}

struct PackZone { var zoneId: String; var level: Level; var hazard: String; var geojson: String; var impactAt: Int64 }
struct PackShelter { var id: String; var name: String; var nameSi: String?; var nameTa: String?; var lat: Double; var lng: Double
    func localizedName(_ lang: String) -> String { lang == "si" ? (nameSi ?? name) : lang == "ta" ? (nameTa ?? name) : name } }
struct GuidanceCard: Identifiable { var id: String; var when: [String]; var icon: String; var title: String; var text: String }

struct EventClock {
    var realAnchor: Int64, simAnchor: Int64, speed: Double, paused = false
    func now(_ real: Int64 = Int64(Date().timeIntervalSince1970 * 1000)) -> Int64 { paused ? simAnchor : simAnchor + Int64(Double(real - realAnchor) * speed) }
}

struct Msg { var title: String; var body: String }

/// A warning from users/{uid}/alerts (risk escalation or coordinator broadcast).
struct LiveAlert: Identifiable, Equatable { var id: String; var source: String; var level: Level; var title: String; var body: String; var createdAt: Int64; var seenAt: Int64? }

struct RiskPack {
    var eventId: String, eventName: String, version: Int
    var level: Level
    var zones: [PackZone], shelters: [PackShelter]
    var guidance: [String: [GuidanceCard]]
    var messages: [String: Msg]
    var clock: EventClock
    var localizedBy: String
}

struct NearestShelter { var shelter: PackShelter; var distanceKm: Double; var bearingDeg: Double }

struct RiskState {
    var level: Level, hazard: String?, zoneId: String?, impactAt: Int64?, etaMin: Int64?, leaveBy: Int64?, minutesToLeave: Int64?
    var travelMin: Int?, bufferMin: Int
    var nearestShelter: NearestShelter?
    var reasons: [String]
}
