import Foundation

// Port of shared/ai/contract.ts.

enum Contract {
    static func render(_ template: String, context: Any? = nil, input: String? = nil, lang: String? = nil) -> String {
        var ctx = ""
        if let c = context as? String { ctx = c }
        else if let c = context, JSONSerialization.isValidJSONObject(c), let d = try? JSONSerialization.data(withJSONObject: c, options: [.sortedKeys]) { ctx = String(decoding: d, as: UTF8.self) }
        return template.replacingOccurrences(of: "{{context}}", with: ctx)
            .replacingOccurrences(of: "{{input}}", with: (input ?? "").replacingOccurrences(of: "\"", with: "'"))
            .replacingOccurrences(of: "{{lang}}", with: lang ?? "en")
    }

    /// First JSON object in model text (handles ```json fences and chatter) — iOS on-device output is prompted, not constrained.
    static func parseJsonLoose(_ text: String) -> [String: Any]? {
        var t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        for p in ["```json", "```JSON", "```"] where t.hasPrefix(p) { t = String(t.dropFirst(p.count)); break }
        if t.hasSuffix("```") { t = String(t.dropLast(3)) }
        t = t.trimmingCharacters(in: .whitespacesAndNewlines)
        if let o = try? JSONSerialization.jsonObject(with: Data(t.utf8)) as? [String: Any] { return o }
        let chars = Array(t)
        guard let start = chars.firstIndex(of: "{") else { return nil }
        var depth = 0, inStr = false, esc = false
        for i in start..<chars.count {
            let c = chars[i]
            if inStr { if esc { esc = false } else if c == "\\" { esc = true } else if c == "\"" { inStr = false }; continue }
            if c == "\"" { inStr = true } else if c == "{" { depth += 1 } else if c == "}" {
                depth -= 1
                if depth == 0 { return try? JSONSerialization.jsonObject(with: Data(String(chars[start...i]).utf8)) as? [String: Any] }
            }
        }
        return nil
    }

    private static func intIn(_ o: [String: Any], _ k: String, _ lo: Int, _ hi: Int) -> Int? {
        let v: Double?
        switch o[k] { case let n as NSNumber: v = n.doubleValue; case let s as String: v = Double(s); default: v = nil }
        guard let d = v, d.isFinite else { return nil }
        return max(lo, min(hi, Int((d + 0.5).rounded(.down))))
    }

    static func coerceSosFields(_ o: [String: Any]?) -> SosFields? {
        guard let o else { return nil }
        var f = SosFields()
        f.people = intIn(o, "people", 1, 50); f.children = intIn(o, "children", 0, 50); f.elderly = intIn(o, "elderly", 0, 50)
        f.mobilityImpaired = intIn(o, "mobilityImpaired", 0, 50); f.injured = intIn(o, "injured", 0, 50); f.waterLevel = intIn(o, "waterLevel", 0, 4)
        if let s = o["situation"] as? String, !s.isEmpty { f.situation = SITUATIONS.contains(s) ? s : "other" }
        if let l = (o["landmark"] as? String)?.trimmingCharacters(in: .whitespaces), !l.isEmpty { f.landmark = String(l.prefix(60)) }
        f.needs = (o["needs"] as? [String] ?? []).filter { NEEDS.contains($0) }
        return f.normalized()
    }

    static func withHouseholdDefaults(_ f: SosFields, _ h: Household) -> SosFields {
        var o = f
        if o.people == nil, h.people > 0 { o.people = h.people }
        if o.children == nil, h.children > 0 { o.children = h.children }
        if o.elderly == nil, h.elderly > 0 { o.elderly = h.elderly }
        if o.mobilityImpaired == nil, h.mobilityImpaired > 0 { o.mobilityImpaired = h.mobilityImpaired }
        o.missing = o.missing.filter { o.value($0) == nil }
        return o
    }

    /// D5 safety rule: only steps whose cardId came from the input; dedupe; max 4.
    static func filterGuidance(_ o: [String: Any]?, cards: [GuidanceCard]) -> [(String, String)] {
        let ids = Set(cards.map(\.id)); var seen = Set<String>()
        return ((o?["steps"] as? [[String: Any]]) ?? []).compactMap { s in
            guard let id = s["cardId"] as? String, let tx = s["text"] as? String, ids.contains(id), !tx.isEmpty, seen.insert(id).inserted else { return nil }
            return (id, String(tx.prefix(200)))
        }.prefix(4).map { $0 }
    }

    // ---- deterministic fallback (keep in step with shared/ai/contract.ts) ----
    private static let num: [String: Int] = ["one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8, "nine": 9, "ten": 10,
        "eka": 1, "deka": 2, "thuna": 3, "hathara": 4, "paha": 5, "onnu": 1, "rendu": 2, "moonu": 3, "naalu": 4, "anju": 5]

    private static func first(_ re: String, _ t: String) -> String? {
        guard let r = try? NSRegularExpression(pattern: re), let m = r.firstMatch(in: t, range: NSRange(t.startIndex..., in: t)), m.numberOfRanges > 1,
              let g = Range(m.range(at: 1), in: t) else { return nil }
        return String(t[g])
    }
    private static func has(_ re: String, _ t: String) -> Bool { t.range(of: re, options: .regularExpression) != nil }
    private static func n(_ s: String?) -> Int? { s.flatMap { Int($0) ?? num[$0.lowercased()] } }

    static func rulesExtract(_ text: String) -> SosFields {
        let cleaned = text.lowercased().replacingOccurrences(of: "[^\\p{L}\\p{N}\\s]", with: " ", options: .regularExpression)
            .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
        let t = " \(cleaned) "
        var f = SosFields()
        f.people = n(first("\\b(\\d+|one|two|three|four|five|six|seven|eight|nine|ten)\\s*(?:of us|people|ppl|persons|adults|denek|denai|dena|per|பேர்|දෙනෙක්|දෙනයි)", t)
            ?? first("\\bwe (?:are|r) (\\d+)\\b", t) ?? first("\\bfamily of (\\d+)\\b", t) ?? first("(\\d+)\\s*(?:දෙනෙක්|දෙනයි|பேர்)", t)).map { max(1, min(50, $0)) }
        f.children = n(first("\\b(\\d+|one|two|three|four)\\s*(?:kids|children|babies|baby|child|குழந்தைகள்|kuzhanthai)", t)) ?? (has("\\b(baby|infant|child)\\b", t) ? 1 : nil)
        if has("\\b(grandma|grandpa|grandmother|grandfather|old (?:lady|man|woman)|elderly|aachchi|seeya|paati|thatha)\\b|பாட்டி|வயதான|වැඩිහිටි", t) { f.elderly = 1 }
        if has("(cant|can t|cannot|can not) (walk|move)|wheelchair|awidinna ba|nadakka mudiyaathu|நடக்க முடியாது|ඇවිදින්න බෑ", t) { f.mobilityImpaired = 1 }
        f.injured = n(first("\\b(\\d+)\\s*(?:injured|hurt|denek thuwala)", t)) ?? (has("\\b(injured|bleeding|broken|hurt|heart attack|unconscious|thuwala)\\b|காயம்|තුවාල", t) ? 1 : nil)
        if has("\\b(no one|nobody) (hurt|injured)\\b", t) { f.injured = 0 }
        if has("\\b(chest|neck|roof level|over head|head high)\\b|පපුව|மார்பு", t) { f.waterLevel = 4 }
        else if has("\\b(waist|hip|ina|idupu)\\b|ඉඟටිය|இடுப்பு", t) { f.waterLevel = 3 }
        else if has("\\b(knee|knees|danahisa|muzhangaal)\\b|දණහිස|முழங்கால்", t) { f.waterLevel = 2 }
        else if has("\\b(ankle)\\b|වළලුකර|கணுக்கால்", t) { f.waterLevel = 1 }
        else if has("\\bno flood\\b", t) { f.waterLevel = 0 }
        if has("\\b(landslide|mud came|naya|naaya)\\b|නාය|நிலச்சரிவு", t) { f.situation = "landslide" }
        else if has("\\b(roof|wahala|koorai)\\b|වහල|கூரை", t) { f.situation = "roof" }
        else if has("\\b(car|van|bus|vehicle|tuk|three wheeler)\\b", t) { f.situation = "vehicle" }
        else if has("\\b(trapped|stuck inside|blocked)\\b|හිරවෙලා|சிக்கி", t) { f.situation = "trapped" }
        else if has("\\b(house|home|upstairs|gedara|veetla|veedu)\\b|නිවස|ගෙදර|வீட்டில்", t) { f.situation = "home" }
        if has("\\b(ambulance|medical|doctor|heart attack|labour|bleeding)\\b", t) { f.needs.append("medical") }
        if has("\\b(insulin|medicine|medication|tablets)\\b", t) { f.needs.append("medication") }
        if has("\\b(food|hungry)\\b", t) { f.needs.append("food") }
        if has("\\bdrinking water\\b", t) { f.needs.append("water") }
        if has("\\b(boat|evacuat|rescue)", t) { f.needs.append("evacuation") }
        if let r = text.range(of: "\\b(?:near|at|behind|opposite|next to)\\s+[A-Za-z0-9' ]{3,40}?(?:temple|church|mosque|kovil|school|bridge|junction|hospital|road|post|market|station)", options: [.regularExpression, .caseInsensitive]) {
            f.landmark = String(String(text[r]).replacingOccurrences(of: "^(near|at)\\s+", with: "", options: [.regularExpression, .caseInsensitive]).prefix(60))
        }
        return f.normalized()
    }

    /// Same scorer as shared/eval/score.ts.
    static func score(_ expected: [String: Any], _ got: SosFields) -> Double {
        if expected.isEmpty { return ((got.people ?? 1) != 1 || (got.injured ?? 0) > 0 || (got.waterLevel ?? 0) > 0) ? 0 : 1 }
        var ok = 0
        for (k, e) in expected {
            switch k {
            case "landmark": if let g = got.landmark?.lowercased(), let es = (e as? String)?.lowercased(), g.contains(es) || es.contains(g) { ok += 1 }
            case "needs": if let es = e as? [String], es.allSatisfy(got.needs.contains) { ok += 1 }
            case "situation": if got.situation == e as? String { ok += 1 }
            default: if let g = got.value(k) as? Int, g == (e as? Int) { ok += 1 }
            }
        }
        return Double(ok) / Double(expected.count)
    }
}
