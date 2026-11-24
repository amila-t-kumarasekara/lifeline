package app.lifeline.core

import java.text.Normalizer
import java.util.Calendar
import java.util.TimeZone
import kotlin.math.max
import kotlin.math.min

// Port of shared/packet/packet.ts — must reproduce shared/packet/test-vectors.json exactly.

data class Packet(
    val kind: Char = 'R',
    val lat: Double,
    val lng: Double,
    val accuracyM: Double? = null,
    val createdAt: Long? = null,
    val people: Int? = null,
    val children: Int? = null,
    val elderly: Int? = null,
    val mobilityImpaired: Int? = null,
    val injured: Int? = null,
    val waterLevel: Int? = null,
    val situation: String? = null,
    val note: String? = null,
)

class PacketException(msg: String) : Exception(msg)

object PacketCodec {
    const val MAX_SMS = 160
    const val MAX_NOTE = 40
    private val NOTE_ALLOWED = Regex("^[A-Za-z0-9 .,'?!:;()/+\\-=&%*\"<>@]$")
    private val UTC = TimeZone.getTimeZone("UTC")

    fun crc8(s: String): Int {
        var crc = 0
        for (ch in s) {
            crc = crc xor (ch.code and 0xff)
            repeat(8) { crc = if (crc and 0x80 != 0) ((crc shl 1) xor 0x07) and 0xff else (crc shl 1) and 0xff }
        }
        return crc
    }

    fun sanitizeNote(note: String): String {
        val decomposed = Normalizer.normalize(note, Normalizer.Form.NFKD).replace(Regex("[\\u0300-\\u036f]"), "")
        val ascii = decomposed.map { c -> if (NOTE_ALLOWED.matches(c.toString())) c else ' ' }.joinToString("")
            .replace(Regex("\\s+"), " ").trim()
        if (ascii.length <= MAX_NOTE) return ascii
        val cut = ascii.substring(0, MAX_NOTE)
        val sp = cut.lastIndexOf(' ')
        return (if (sp > 25) cut.substring(0, sp) else cut).trim()
    }

    private fun clamp(v: Number, maxV: Int) = max(0, min(maxV, jsRound(v.toDouble())))

    /** JavaScript Math.round semantics (half rounds up). */
    private fun jsRound(v: Double) = kotlin.math.floor(v + 0.5).toInt()

    private fun fixed5(v: Double): String {
        // JS toFixed(5) rounds the exact binary value, half away from zero.
        return java.math.BigDecimal(v).setScale(5, java.math.RoundingMode.HALF_UP).toPlainString()
    }

    private fun encodeTime(ms: Long): String {
        val c = Calendar.getInstance(UTC).apply { timeInMillis = ms }
        return "t%02d%02d%02d".format(c.get(Calendar.DAY_OF_MONTH), c.get(Calendar.HOUR_OF_DAY), c.get(Calendar.MINUTE))
    }

    fun encode(p: Packet): String {
        val parts = mutableListOf("LL1", p.kind.toString(), "${fixed5(p.lat)},${fixed5(p.lng)}")
        p.accuracyM?.let { parts += "a${clamp(it, 9999)}" }
        p.createdAt?.let { parts += encodeTime(it) }
        p.people?.let { parts += "p${clamp(it, 99)}" }
        p.children?.let { parts += "c${clamp(it, 99)}" }
        p.elderly?.let { parts += "e${clamp(it, 99)}" }
        p.mobilityImpaired?.let { parts += "m${clamp(it, 99)}" }
        p.injured?.let { parts += "i${clamp(it, 99)}" }
        p.waterLevel?.let { parts += "w${clamp(it, 4)}" }
        p.situation?.let { parts += "s:$it" }
        var body = parts.joinToString(" ")
        if (!p.note.isNullOrEmpty()) {
            var note = sanitizeNote(p.note)
            val room = MAX_SMS - body.length - " n:".length - " #FF".length
            if (room < note.length) note = note.substring(0, max(0, room)).trim()
            if (note.isNotEmpty()) body += " n:$note"
        }
        return "$body #%02X".format(crc8(body))
    }

    fun decodeTime(ddhhmm: String, refMs: Long): Long {
        val dd = ddhhmm.substring(0, 2).toInt(); val hh = ddhhmm.substring(2, 4).toInt(); val mm = ddhhmm.substring(4, 6).toInt()
        val ref = Calendar.getInstance(UTC).apply { timeInMillis = refMs }
        for (back in 0 until 3) {
            val c = Calendar.getInstance(UTC).apply { clear(); set(ref.get(Calendar.YEAR), ref.get(Calendar.MONTH), 1); add(Calendar.MONTH, -back) }
            if (dd > c.getActualMaximum(Calendar.DAY_OF_MONTH)) continue
            c.set(Calendar.DAY_OF_MONTH, dd); c.set(Calendar.HOUR_OF_DAY, hh); c.set(Calendar.MINUTE, mm)
            if (c.timeInMillis <= refMs + 86_400_000L) return c.timeInMillis
        }
        return Calendar.getInstance(UTC).apply { timeInMillis = refMs; set(Calendar.DAY_OF_MONTH, dd); set(Calendar.HOUR_OF_DAY, hh); set(Calendar.MINUTE, mm); set(Calendar.SECOND, 0); set(Calendar.MILLISECOND, 0) }.timeInMillis
    }

    fun decode(raw: String, refMs: Long = System.currentTimeMillis()): Packet {
        val s = raw.trim().replace(Regex("\\s+"), " ")
        val m = Regex("^(.*) #([0-9A-Fa-f]{2})$").find(s) ?: throw PacketException("missing checksum")
        val body = m.groupValues[1]
        if (crc8(body) != m.groupValues[2].toInt(16)) throw PacketException("checksum mismatch")
        var rest = body
        var note: String? = null
        val ni = rest.indexOf(" n:")
        if (ni >= 0) { note = rest.substring(ni + 3); rest = rest.substring(0, ni) }
        val tok = rest.split(" ")
        if (tok[0] != "LL1") throw PacketException("unknown protocol")
        val kind = tok.getOrNull(1)?.singleOrNull() ?: throw PacketException("bad kind")
        if (kind !in "RSU") throw PacketException("bad kind")
        val ll = tok.getOrNull(2)?.split(",") ?: throw PacketException("bad location")
        val lat = ll.getOrNull(0)?.toDoubleOrNull(); val lng = ll.getOrNull(1)?.toDoubleOrNull()
        if (lat == null || lng == null || kotlin.math.abs(lat) > 90 || kotlin.math.abs(lng) > 180) throw PacketException("bad location")
        var p = Packet(kind, lat, lng, note = note)
        for (t in tok.drop(3)) {
            if (t.startsWith("s:")) { val sit = t.substring(2); p = p.copy(situation = if (sit in SITUATIONS) sit else "other"); continue }
            if (t.isEmpty()) continue
            val key = t[0]; val v = t.substring(1)
            if (key == 't' && Regex("^\\d{6}$").matches(v)) { p = p.copy(createdAt = decodeTime(v, refMs)); continue }
            val n = v.toIntOrNull() ?: continue
            p = when (key) {
                'a' -> p.copy(accuracyM = n.toDouble()); 'p' -> p.copy(people = n); 'c' -> p.copy(children = n)
                'e' -> p.copy(elderly = n); 'm' -> p.copy(mobilityImpaired = n); 'i' -> p.copy(injured = n)
                'w' -> p.copy(waterLevel = min(4, n)); else -> p
            }
        }
        return p
    }

    private val WATER = listOf("none", "ankle", "knee", "waist", "chest/roof")

    fun humanReadable(p: Packet): String {
        val bits = mutableListOf(
            if (p.kind == 'S') "I am SAFE" else "I NEED RESCUE",
            "Location https://maps.google.com/?q=${fixed5(p.lat)},${fixed5(p.lng)}",
        )
        p.people?.let { bits += "$it people" }
        p.injured?.takeIf { it > 0 }?.let { bits += "$it injured" }
        p.waterLevel?.let { bits += "water ${WATER[it]}" }
        p.situation?.let { bits += "at $it" }
        p.note?.takeIf { it.isNotEmpty() }?.let { bits += it }
        return bits.joinToString(". ") + ". (Lifeline)"
    }
}
