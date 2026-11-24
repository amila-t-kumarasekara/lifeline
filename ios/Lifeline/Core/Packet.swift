import Foundation

// Port of shared/packet/packet.ts — must reproduce shared/packet/test-vectors.json exactly.

struct Packet: Equatable {
    var kind: Character = "R"
    var lat: Double, lng: Double
    var accuracyM: Double? = nil
    var createdAt: Int64? = nil
    var people: Int? = nil, children: Int? = nil, elderly: Int? = nil, mobilityImpaired: Int? = nil, injured: Int? = nil, waterLevel: Int? = nil
    var situation: String? = nil
    var note: String? = nil
}

enum PacketError: Error { case checksum, missingChecksum, protocolVersion, kind, location }

enum PacketCodec {
    static let maxSMS = 160
    static let maxNote = 40
    private static let allowed = Set("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789 .,'?!:;()/+-=&%*\"<>@".unicodeScalars)
    private static var utc: Calendar { var c = Calendar(identifier: .gregorian); c.timeZone = TimeZone(identifier: "UTC")!; return c }

    static func crc8(_ s: String) -> Int {
        var crc = 0
        for u in s.utf16 {
            crc ^= Int(u) & 0xff
            for _ in 0..<8 { crc = (crc & 0x80) != 0 ? ((crc << 1) ^ 0x07) & 0xff : (crc << 1) & 0xff }
        }
        return crc
    }

    static func sanitizeNote(_ note: String) -> String {
        let decomposed = note.decomposedStringWithCompatibilityMapping
        var out = ""
        for sc in decomposed.unicodeScalars {
            if (0x300...0x36f).contains(Int(sc.value)) { continue }
            out.unicodeScalars.append(allowed.contains(sc) ? sc : " ")
        }
        let ascii = out.split(whereSeparator: { $0 == " " }).joined(separator: " ")
        if ascii.count <= maxNote { return ascii }
        let cut = String(ascii.prefix(maxNote))
        if let sp = cut.lastIndex(of: " "), cut.distance(from: cut.startIndex, to: sp) > 25 { return String(cut[..<sp]).trimmingCharacters(in: .whitespaces) }
        return cut.trimmingCharacters(in: .whitespaces)
    }

    /// JavaScript Math.round semantics.
    private static func jsRound(_ v: Double) -> Int { Int((v + 0.5).rounded(.down)) }
    private static func clamp(_ v: Double, _ hi: Int) -> Int { max(0, min(hi, jsRound(v))) }
    private static func fixed5(_ v: Double) -> String {
        // JS toFixed rounds the exact binary value half away from zero.
        let d = NSDecimalNumber(decimal: Decimal(string: String(format: "%.20f", v))!)
        return d.rounding(accordingToBehavior: NSDecimalNumberHandler(roundingMode: .plain, scale: 5, raiseOnExactness: false, raiseOnOverflow: false, raiseOnUnderflow: false, raiseOnDivideByZero: false))
            .description.padFraction(5)
    }

    private static func encodeTime(_ ms: Int64) -> String {
        let c = utc.dateComponents([.day, .hour, .minute], from: Date(timeIntervalSince1970: Double(ms) / 1000))
        return String(format: "t%02d%02d%02d", c.day!, c.hour!, c.minute!)
    }

    static func encode(_ p: Packet) -> String {
        var parts = ["LL1", String(p.kind), "\(fixed5(p.lat)),\(fixed5(p.lng))"]
        if let v = p.accuracyM { parts.append("a\(clamp(v, 9999))") }
        if let v = p.createdAt { parts.append(encodeTime(v)) }
        if let v = p.people { parts.append("p\(clamp(Double(v), 99))") }
        if let v = p.children { parts.append("c\(clamp(Double(v), 99))") }
        if let v = p.elderly { parts.append("e\(clamp(Double(v), 99))") }
        if let v = p.mobilityImpaired { parts.append("m\(clamp(Double(v), 99))") }
        if let v = p.injured { parts.append("i\(clamp(Double(v), 99))") }
        if let v = p.waterLevel { parts.append("w\(clamp(Double(v), 4))") }
        if let v = p.situation { parts.append("s:\(v)") }
        var body = parts.joined(separator: " ")
        if let n = p.note, !n.isEmpty {
            var note = sanitizeNote(n)
            let room = maxSMS - body.count - 3 - 4
            if room < note.count { note = String(note.prefix(max(0, room))).trimmingCharacters(in: .whitespaces) }
            if !note.isEmpty { body += " n:\(note)" }
        }
        return body + String(format: " #%02X", crc8(body))
    }

    static func decodeTime(_ s: String, ref: Int64) -> Int64 {
        let a = Array(s); let dd = Int(String(a[0...1]))!, hh = Int(String(a[2...3]))!, mm = Int(String(a[4...5]))!
        let cal = utc
        let refDate = Date(timeIntervalSince1970: Double(ref) / 1000)
        let rc = cal.dateComponents([.year, .month], from: refDate)
        for back in 0..<3 {
            guard let first = cal.date(from: DateComponents(year: rc.year, month: rc.month! - back, day: 1)),
                  let days = cal.range(of: .day, in: .month, for: first)?.count, dd <= days else { continue }
            var c = cal.dateComponents([.year, .month], from: first); c.day = dd; c.hour = hh; c.minute = mm
            let t = Int64(cal.date(from: c)!.timeIntervalSince1970 * 1000)
            if t <= ref + 86_400_000 { return t }
        }
        return ref
    }

    static func decode(_ raw: String, ref: Int64 = Int64(Date().timeIntervalSince1970 * 1000)) throws -> Packet {
        let s = raw.trimmingCharacters(in: .whitespacesAndNewlines).split(whereSeparator: \.isWhitespace).joined(separator: " ")
        guard let hashR = s.range(of: " #", options: .backwards), s.distance(from: hashR.upperBound, to: s.endIndex) == 2,
              let crc = Int(s[hashR.upperBound...], radix: 16) else { throw PacketError.missingChecksum }
        let body = String(s[..<hashR.lowerBound])
        guard crc8(body) == crc else { throw PacketError.checksum }
        var rest = body; var note: String?
        if let r = rest.range(of: " n:") { note = String(rest[r.upperBound...]); rest = String(rest[..<r.lowerBound]) }
        let tok = rest.split(separator: " ").map(String.init)
        guard tok.first == "LL1" else { throw PacketError.protocolVersion }
        guard tok.count > 2, let k = tok[1].first, tok[1].count == 1, "RSU".contains(k) else { throw PacketError.kind }
        let ll = tok[2].split(separator: ",")
        guard ll.count == 2, let lat = Double(ll[0]), let lng = Double(ll[1]), abs(lat) <= 90, abs(lng) <= 180 else { throw PacketError.location }
        var p = Packet(kind: k, lat: lat, lng: lng, note: note)
        for t in tok.dropFirst(3) {
            if t.hasPrefix("s:") { let sit = String(t.dropFirst(2)); p.situation = SITUATIONS.contains(sit) ? sit : "other"; continue }
            guard let key = t.first else { continue }
            let v = String(t.dropFirst())
            if key == "t", v.count == 6, Int(v) != nil { p.createdAt = decodeTime(v, ref: ref); continue }
            guard let n = Int(v) else { continue }
            switch key {
            case "a": p.accuracyM = Double(n); case "p": p.people = n; case "c": p.children = n; case "e": p.elderly = n
            case "m": p.mobilityImpaired = n; case "i": p.injured = n; case "w": p.waterLevel = min(4, n); default: break
            }
        }
        return p
    }

    static func humanReadable(_ p: Packet) -> String {
        let water = ["none", "ankle", "knee", "waist", "chest/roof"]
        var bits = [p.kind == "S" ? "I am SAFE" : "I NEED RESCUE", "Location https://maps.google.com/?q=\(fixed5(p.lat)),\(fixed5(p.lng))"]
        if let v = p.people { bits.append("\(v) people") }
        if let v = p.injured, v > 0 { bits.append("\(v) injured") }
        if let v = p.waterLevel { bits.append("water \(water[v])") }
        if let v = p.situation { bits.append("at \(v)") }
        if let v = p.note, !v.isEmpty { bits.append(v) }
        return bits.joined(separator: ". ") + ". (Lifeline)"
    }
}

private extension String {
    func padFraction(_ n: Int) -> String {
        var s = self
        if !s.contains(".") { s += "." }
        let frac = s.split(separator: ".", omittingEmptySubsequences: false).last!.count
        return s + String(repeating: "0", count: max(0, n - frac))
    }
}
