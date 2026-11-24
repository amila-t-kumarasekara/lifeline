package app.lifeline.core

import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

// Port of shared/ai/contract.ts: prompt rendering, JSON parse/repair, D5 filter, rules fallback.

object Contract {
    fun render(template: String, context: Any? = null, input: String? = null, lang: String? = null): String =
        template
            .replace("{{context}}", when (context) { null -> ""; is String -> context; is JSONObject -> context.toString(); is Map<*, *> -> JSONObject(context).toString(); else -> context.toString() })
            .replace("{{input}}", (input ?: "").replace("\"", "'"))
            .replace("{{lang}}", lang ?: "en")

    /** First JSON object in model text (handles ```json fences and chatter). */
    fun parseJsonLoose(text: String): JSONObject? {
        val t = text.trim().removePrefix("```json").removePrefix("```JSON").removePrefix("```").removeSuffix("```").trim()
        runCatching { return JSONObject(t) }
        val start = t.indexOf('{'); if (start < 0) return null
        var depth = 0; var inStr = false; var esc = false
        for (i in start until t.length) {
            val c = t[i]
            if (inStr) { if (esc) esc = false else if (c == '\\') esc = true else if (c == '"') inStr = false; continue }
            when (c) {
                '"' -> inStr = true
                '{' -> depth++
                '}' -> if (--depth == 0) return runCatching { JSONObject(t.substring(start, i + 1)) }.getOrNull()
            }
        }
        return null
    }

    private fun intIn(o: JSONObject, k: String, lo: Int, hi: Int): Int? {
        if (!o.has(k) || o.isNull(k)) return null
        val v = o.opt(k)
        val d = when (v) { is Number -> v.toDouble(); is String -> v.toDoubleOrNull(); else -> null } ?: return null
        return max(lo, min(hi, d.roundToInt()))
    }

    fun coerceSosFields(o: JSONObject?): SosFields? {
        o ?: return null
        val sit = o.optString("situation", "").takeIf { it.isNotEmpty() }?.let { if (it in SITUATIONS) it else "other" }
        val needs = o.optJSONArray("needs")?.let { a -> (0 until a.length()).map { a.optString(it) }.filter { it in NEEDS } } ?: emptyList()
        val f = SosFields(
            people = intIn(o, "people", 1, 50), children = intIn(o, "children", 0, 50), elderly = intIn(o, "elderly", 0, 50),
            mobilityImpaired = intIn(o, "mobilityImpaired", 0, 50), injured = intIn(o, "injured", 0, 50),
            waterLevel = intIn(o, "waterLevel", 0, 4), situation = sit,
            landmark = o.optString("landmark", "").trim().takeIf { it.isNotEmpty() }?.take(60), needs = needs,
        )
        return f.copy(missing = MISSING_FIELDS.filter { it != "landmark" && f.valueOf(it) == null })
    }

    fun withHouseholdDefaults(f: SosFields, h: Household): SosFields = f.copy(
        people = f.people ?: h.people.takeIf { it > 0 },
        children = f.children ?: h.children.takeIf { it > 0 },
        elderly = f.elderly ?: h.elderly.takeIf { it > 0 },
        mobilityImpaired = f.mobilityImpaired ?: h.mobilityImpaired.takeIf { it > 0 },
    ).let { it.copy(missing = it.missing.filter { m -> it.valueOf(m) == null }) }

    /** D5 safety rule: only steps whose cardId came from the input, deduped, max 4. */
    fun filterGuidance(o: JSONObject?, cards: List<GuidanceCard>): List<Pair<String, String>> {
        val ids = cards.map { it.id }.toSet()
        val arr = o?.optJSONArray("steps") ?: return emptyList()
        val seen = HashSet<String>()
        return (0 until arr.length()).mapNotNull { arr.optJSONObject(it) }
            .mapNotNull { s -> val id = s.optString("cardId"); val tx = s.optString("text"); if (id in ids && tx.isNotEmpty() && seen.add(id)) id to tx.take(200) else null }
            .take(4)
    }

    // ---- deterministic fallback (keep in step with shared/ai/contract.ts) ----
    private val NUM = mapOf("one" to 1, "two" to 2, "three" to 3, "four" to 4, "five" to 5, "six" to 6, "seven" to 7, "eight" to 8, "nine" to 9, "ten" to 10,
        "eka" to 1, "deka" to 2, "thuna" to 3, "hathara" to 4, "paha" to 5, "onnu" to 1, "rendu" to 2, "moonu" to 3, "naalu" to 4, "anju" to 5)
    private fun num(s: String) = s.toIntOrNull() ?: NUM[s.lowercase()]

    fun rulesExtract(text: String): SosFields {
        val t = " " + text.lowercase().replace(Regex("[^\\p{L}\\p{N}\\s]"), " ").replace(Regex("\\s+"), " ") + " "
        fun m(re: String) = Regex(re).find(t)
        fun has(re: String) = Regex(re).containsMatchIn(t)
        val people = (m("\\b(\\d+|one|two|three|four|five|six|seven|eight|nine|ten)\\s*(?:of us|people|ppl|persons|adults|denek|denai|dena|per|பேர்|දෙනෙක්|දෙනයි)")
            ?: m("\\bwe (?:are|r) (\\d+)\\b") ?: m("\\bfamily of (\\d+)\\b") ?: m("(\\d+)\\s*(?:දෙනෙක්|දෙනයි|பேர்)"))?.groupValues?.get(1)?.let(::num)
        val kids = m("\\b(\\d+|one|two|three|four)\\s*(?:kids|children|babies|baby|child|குழந்தைகள்|kuzhanthai)")?.groupValues?.get(1)?.let(::num)
            ?: if (has("\\b(baby|infant|child)\\b")) 1 else null
        val elderly = if (has("\\b(grandma|grandpa|grandmother|grandfather|old (?:lady|man|woman)|elderly|aachchi|seeya|paati|thatha)\\b|பாட்டி|வயதான|වැඩිහිටි")) 1 else null
        val mobility = if (has("(cant|can t|cannot|can not) (walk|move)|wheelchair|awidinna ba|nadakka mudiyaathu|நடக்க முடியாது|ඇවිදින්න බෑ")) 1 else null
        var injured = m("\\b(\\d+)\\s*(?:injured|hurt|denek thuwala)")?.groupValues?.get(1)?.toIntOrNull()
            ?: if (has("\\b(injured|bleeding|broken|hurt|heart attack|unconscious|thuwala)\\b|காயம்|තුවාල")) 1 else null
        if (has("\\b(no one|nobody) (hurt|injured)\\b")) injured = 0
        val water = when {
            has("\\b(chest|neck|roof level|over head|head high)\\b|පපුව|மார்பு") -> 4
            has("\\b(waist|hip|ina|idupu)\\b|ඉඟටිය|இடுப்பு") -> 3
            has("\\b(knee|knees|danahisa|muzhangaal)\\b|දණහිස|முழங்கால்") -> 2
            has("\\b(ankle)\\b|වළලුකර|கணுக்கால்") -> 1
            has("\\bno flood\\b") -> 0
            else -> null
        }
        val sit = when {
            has("\\b(landslide|mud came|naya|naaya)\\b|නාය|நிலச்சரிவு") -> "landslide"
            has("\\b(roof|wahala|koorai)\\b|වහල|கூரை") -> "roof"
            has("\\b(car|van|bus|vehicle|tuk|three wheeler)\\b") -> "vehicle"
            has("\\b(trapped|stuck inside|blocked)\\b|හිරවෙලා|சிக்கி") -> "trapped"
            has("\\b(house|home|upstairs|gedara|veetla|veedu)\\b|නිවස|ගෙදර|வீட்டில்") -> "home"
            else -> null
        }
        val needs = buildList {
            if (has("\\b(ambulance|medical|doctor|heart attack|labour|bleeding)\\b")) add("medical")
            if (has("\\b(insulin|medicine|medication|tablets)\\b")) add("medication")
            if (has("\\b(food|hungry)\\b")) add("food")
            if (has("\\bdrinking water\\b")) add("water")
            if (has("\\b(boat|evacuat|rescue)")) add("evacuation")
        }
        val lm = Regex("\\b(?:near|at|behind|opposite|next to)\\s+([A-Za-z0-9' ]{3,40}?(?:temple|church|mosque|kovil|school|bridge|junction|hospital|road|post|market|station))", RegexOption.IGNORE_CASE)
            .find(text)?.value?.replace(Regex("^(near|at)\\s+", RegexOption.IGNORE_CASE), "")?.trim()?.take(60)
        val f = SosFields(people?.coerceIn(1, 50), kids, elderly, mobility, injured, water, sit, lm, needs)
        return f.copy(missing = MISSING_FIELDS.filter { it != "landmark" && f.valueOf(it) == null })
    }

    /** Same scorer as shared/eval/score.ts. */
    fun score(expected: JSONObject, got: SosFields): Double {
        val keys = expected.keys().asSequence().toList()
        if (keys.isEmpty()) {
            val invented = (got.people != null && got.people != 1) || (got.injured ?: 0) > 0 || (got.waterLevel ?: 0) > 0
            return if (invented) 0.0 else 1.0
        }
        var ok = 0
        for (k in keys) {
            ok += when (k) {
                "landmark" -> { val e = expected.getString(k).lowercase(); val g = got.landmark?.lowercase(); if (g != null && (g.contains(e) || e.contains(g))) 1 else 0 }
                "needs" -> { val e = expected.getJSONArray(k); if ((0 until e.length()).all { e.getString(it) in got.needs }) 1 else 0 }
                "situation" -> if (got.situation == expected.getString(k)) 1 else 0
                else -> if (got.valueOf(k) == expected.getInt(k)) 1 else 0
            }
        }
        return ok.toDouble() / keys.size
    }

    fun jsonArrayOf(list: List<String>) = JSONArray(list)
}
