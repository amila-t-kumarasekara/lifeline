package app.lifeline

import app.lifeline.core.Household
import app.lifeline.core.LatLng
import app.lifeline.core.Level
import app.lifeline.core.PackShelter
import app.lifeline.core.PackZone
import app.lifeline.core.Packet
import app.lifeline.core.PacketCodec
import app.lifeline.core.Risk
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Runs the SAME fixture files as the TypeScript and Swift tests: results must match exactly. */
class SharedFixturesTest {
    private fun res(name: String) = JSONObject(javaClass.classLoader!!.getResource(name)!!.readText())

    @Test fun packetVectors() {
        val v = res("test-vectors.json").getJSONArray("vectors")
        for (i in 0 until v.length()) {
            val o = v.getJSONObject(i); val p = o.getJSONObject("input")
            fun int(k: String) = if (p.has(k)) p.getInt(k) else null
            val packet = Packet(
                kind = p.getString("kind")[0], lat = p.getDouble("lat"), lng = p.getDouble("lng"),
                accuracyM = if (p.has("accuracyM")) p.getDouble("accuracyM") else null,
                createdAt = if (p.has("createdAt")) p.getLong("createdAt") else null,
                people = int("people"), children = int("children"), elderly = int("elderly"), mobilityImpaired = int("mobilityImpaired"),
                injured = int("injured"), waterLevel = int("waterLevel"), situation = p.optString("situation").ifEmpty { null }, note = p.optString("note").ifEmpty { null },
            )
            val enc = PacketCodec.encode(packet)
            assertEquals("vector $i", o.getString("encoded"), enc)
            assertTrue(enc.length <= 160)
            val d = PacketCodec.decode(enc, (packet.createdAt ?: 0L) + 3_600_000)
            assertEquals(packet.people, d.people)
            packet.createdAt?.let { assertEquals(it / 60_000 * 60_000, d.createdAt) }
        }
    }

    @Test fun crcCheckValue() = assertEquals(0xF4, PacketCodec.crc8("123456789"))

    @Test fun riskFixtures() {
        val f = res("test-fixtures.json")
        val za = f.getJSONArray("zones")
        val zones = (0 until za.length()).map { za.getJSONObject(it).let { z -> PackZone(z.getString("zoneId"), Level.valueOf(z.getString("level")), z.getString("hazard"), z.getString("geojson"), z.getLong("impactAt")) } }
        val sa = f.getJSONArray("shelters")
        val shelters = (0 until sa.length()).map { sa.getJSONObject(it).let { s -> PackShelter(s.getString("id"), s.getString("name"), null, null, s.getDouble("lat"), s.getDouble("lng")) } }
        val cases = f.getJSONArray("cases")
        for (i in 0 until cases.length()) {
            val c = cases.getJSONObject(i); val e = c.getJSONObject("expected")
            val h = c.getJSONObject("household").let { Household(it.getInt("people"), it.getInt("children"), it.getInt("elderly"), it.getInt("mobilityImpaired"), it.getInt("pets")) }
            val p = c.getJSONObject("point").let { LatLng(it.getDouble("lat"), it.getDouble("lng")) }
            val r = Risk.evaluate(p, h, zones, shelters, c.getLong("now"))
            val name = c.getString("name")
            assertEquals(name, e.getString("level"), r.level.name)
            assertEquals(name, e.opt("zoneId").takeIf { it != JSONObject.NULL }, r.zoneId)
            assertEquals(name, e.opt("leaveBy").takeIf { it != JSONObject.NULL }?.let { (it as Number).toLong() }, r.leaveBy)
            assertEquals(name, e.opt("travelMin").takeIf { it != JSONObject.NULL }?.let { (it as Number).toInt() }, r.travelMin)
            val reasons = e.getJSONArray("reasons").let { a -> (0 until a.length()).map { a.getString(it) } }
            assertEquals(name, reasons, r.reasons)
        }
    }
}
