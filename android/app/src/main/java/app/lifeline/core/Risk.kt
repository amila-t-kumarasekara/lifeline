package app.lifeline.core

import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.asin
import kotlin.math.atan2
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

// Port of shared/risk/risk.ts — must reproduce shared/risk/test-fixtures.json exactly.
// Runs fully offline: GPS + cached zones → level, ETA, leave-by. No network, no model.

data class RiskConfig(
    val bufferDefaultMin: Int = 60,
    val bufferVulnerableMin: Int = 120,
    val walkKmhDefault: Double = 4.5,
    val walkKmhVulnerable: Double = 3.0,
    val detourFactor: Double = 1.3,
)

object Risk {
    private const val R_EARTH_KM = 6371.0088
    private fun rad(d: Double) = d * Math.PI / 180

    fun haversineKm(a: LatLng, b: LatLng): Double {
        val dLat = rad(b.lat - a.lat); val dLng = rad(b.lng - a.lng)
        val h = sin(dLat / 2).let { it * it } + cos(rad(a.lat)) * cos(rad(b.lat)) * sin(dLng / 2).let { it * it }
        return 2 * R_EARTH_KM * asin(min(1.0, sqrt(h)))
    }

    fun bearingDeg(a: LatLng, b: LatLng): Double {
        val y = sin(rad(b.lng - a.lng)) * cos(rad(b.lat))
        val x = cos(rad(a.lat)) * sin(rad(b.lat)) - sin(rad(a.lat)) * cos(rad(b.lat)) * cos(rad(b.lng - a.lng))
        return (Math.toDegrees(atan2(y, x)) + 360) % 360
    }

    private fun pointInRing(p: LatLng, ring: JSONArray): Boolean {
        var inside = false
        var j = ring.length() - 1
        for (i in 0 until ring.length()) {
            val xi = ring.getJSONArray(i).getDouble(0); val yi = ring.getJSONArray(i).getDouble(1)
            val xj = ring.getJSONArray(j).getDouble(0); val yj = ring.getJSONArray(j).getDouble(1)
            if ((yi > p.lat) != (yj > p.lat) && p.lng < (xj - xi) * (p.lat - yi) / (yj - yi) + xi) inside = !inside
            j = i
        }
        return inside
    }

    private fun pointInPolygon(p: LatLng, rings: JSONArray): Boolean {
        if (rings.length() == 0 || !pointInRing(p, rings.getJSONArray(0))) return false
        for (k in 1 until rings.length()) if (pointInRing(p, rings.getJSONArray(k))) return false
        return true
    }

    private val geomCache = HashMap<String, JSONObject>()

    fun pointInGeometry(p: LatLng, geojson: String): Boolean {
        val g = geomCache.getOrPut(geojson) { if (geomCache.size > 500) geomCache.clear(); JSONObject(geojson) }
        val coords = g.getJSONArray("coordinates")
        return when (g.getString("type")) {
            "Polygon" -> pointInPolygon(p, coords)
            "MultiPolygon" -> (0 until coords.length()).any { pointInPolygon(p, coords.getJSONArray(it)) }
            else -> false
        }
    }

    fun isVulnerable(h: Household) = h.elderly > 0 || h.mobilityImpaired > 0

    fun nearestShelter(p: LatLng, shelters: List<PackShelter>): NearestShelter? =
        shelters.map { NearestShelter(it, haversineKm(p, LatLng(it.lat, it.lng)), bearingDeg(p, LatLng(it.lat, it.lng))) }
            .minByOrNull { it.distanceKm }

    private fun jsRound(v: Double) = kotlin.math.floor(v + 0.5).toLong()

    fun evaluate(point: LatLng, household: Household, zones: List<PackZone>, shelters: List<PackShelter>, now: Long, cfg: RiskConfig = RiskConfig()): RiskState {
        val vulnerable = isVulnerable(household)
        val bufferMin = if (vulnerable) cfg.bufferVulnerableMin else cfg.bufferDefaultMin
        val shelter = nearestShelter(point, shelters)
        var hit: PackZone? = null
        for (z in zones) {
            if (!pointInGeometry(point, z.geojson)) continue
            val h = hit
            if (h == null || z.level.ordinal > h.level.ordinal || (z.level == h.level && z.impactAt < h.impactAt)) hit = z
        }
        val reasons = mutableListOf<String>()
        val zone = hit ?: return RiskState(Level.SAFE, null, null, null, null, null, null, null, bufferMin, shelter, reasons)

        val etaMin = jsRound((zone.impactAt - now) / 60_000.0)
        val travelMin = shelter?.let {
            val speed = if (vulnerable) cfg.walkKmhVulnerable else cfg.walkKmhDefault
            ceil(it.distanceKm * cfg.detourFactor / speed * 60).toInt()
        }
        val leaveBy = zone.impactAt - ((travelMin ?: 0) + bufferMin) * 60_000L
        val minutesToLeave = jsRound((leaveBy - now) / 60_000.0)

        reasons += "zone:${zone.hazard}:${zone.level}"
        if (etaMin <= 0) reasons += "impact_now"
        if (vulnerable) reasons += "household_vulnerable"
        if (household.children > 0) reasons += "children"
        if (minutesToLeave <= 0 && etaMin > 0) reasons += "leave_now"
        if (shelter != null && shelter.distanceKm > 5) reasons += "shelter_far"
        return RiskState(zone.level, zone.hazard, zone.zoneId, zone.impactAt, etaMin, leaveBy, minutesToLeave, travelMin, bufferMin, shelter, reasons)
    }

    fun isEscalation(prev: Level?, next: Level) = next.ordinal > (prev ?: Level.SAFE).ordinal
}
