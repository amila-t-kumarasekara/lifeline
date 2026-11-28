package app.lifeline.core

// Mirrors shared/types.ts.

enum class Level { SAFE, WATCH, WARNING, DANGER }

/** A warning from users/{uid}/alerts (risk escalation or coordinator broadcast). */
data class Alert(val id: String, val source: String, val level: Level, val title: String, val body: String, val createdAt: Long, val seenAt: Long?)

enum class Intent(val wire: String) { STAYING("staying"), EVACUATING("evacuating"), AT_SHELTER("at_shelter"), UNKNOWN("unknown") }

val SITUATIONS = listOf("home", "roof", "vehicle", "trapped", "landslide", "injury", "other")
val MISSING_FIELDS = listOf("people", "injured", "waterLevel", "situation", "landmark")
val NEEDS = listOf("evacuation", "medical", "water", "food", "medication", "shelter")

data class LatLng(val lat: Double, val lng: Double)

data class Household(
    val people: Int = 3,
    val children: Int = 1,
    val elderly: Int = 1,
    val mobilityImpaired: Int = 1,
    val pets: Int = 0,
) {
    fun toMap() = mapOf("people" to people, "children" to children, "elderly" to elderly, "mobilityImpaired" to mobilityImpaired, "pets" to pets)
}

data class SosFields(
    val people: Int? = null,
    val children: Int? = null,
    val elderly: Int? = null,
    val mobilityImpaired: Int? = null,
    val injured: Int? = null,
    val waterLevel: Int? = null,
    val situation: String? = null,
    val landmark: String? = null,
    val needs: List<String> = emptyList(),
    val missing: List<String> = emptyList(),
    val note: String? = null,
) {
    fun valueOf(field: String): Any? = when (field) {
        "people" -> people; "children" -> children; "elderly" -> elderly; "mobilityImpaired" -> mobilityImpaired
        "injured" -> injured; "waterLevel" -> waterLevel; "situation" -> situation; "landmark" -> landmark
        else -> null
    }

    /** Recompute `missing` from what is actually known. */
    fun normalized(): SosFields = copy(missing = MISSING_FIELDS.filter { f ->
        valueOf(f) == null && (f != "landmark" || missing.contains("landmark"))
    })

    fun toMap(): Map<String, Any> = buildMap {
        people?.let { put("people", it) }; children?.let { put("children", it) }; elderly?.let { put("elderly", it) }
        mobilityImpaired?.let { put("mobilityImpaired", it) }; injured?.let { put("injured", it) }
        waterLevel?.let { put("waterLevel", it) }; situation?.let { put("situation", it) }; landmark?.let { put("landmark", it) }
        if (needs.isNotEmpty()) put("needs", needs)
        put("missing", missing)
        note?.let { put("note", it) }
    }
}

data class PackZone(val zoneId: String, val level: Level, val hazard: String, val geojson: String, val impactAt: Long)

data class PackShelter(val id: String, val name: String, val nameSi: String?, val nameTa: String?, val lat: Double, val lng: Double) {
    fun localizedName(lang: String) = when (lang) { "si" -> nameSi ?: name; "ta" -> nameTa ?: name; else -> name }
}

data class GuidanceCard(val id: String, val whenLevels: List<String>, val icon: String, val title: String, val text: String)

data class EventClock(val realAnchor: Long, val simAnchor: Long, val speed: Double, val paused: Boolean = false) {
    fun now(real: Long = System.currentTimeMillis()): Long =
        if (paused) simAnchor else simAnchor + ((real - realAnchor) * speed).toLong()
}

data class Msg(val title: String, val body: String)

data class RiskPack(
    val eventId: String,
    val eventName: String,
    val version: Long,
    val level: Level,
    val zones: List<PackZone>,
    val shelters: List<PackShelter>,
    val guidance: Map<String, List<GuidanceCard>>,
    val messages: Map<String, Msg>,
    val clock: EventClock,
    val localizedBy: String,
)

data class NearestShelter(val shelter: PackShelter, val distanceKm: Double, val bearingDeg: Double)

data class RiskState(
    val level: Level,
    val hazard: String?,
    val zoneId: String?,
    val impactAt: Long?,
    val etaMin: Long?,
    val leaveBy: Long?,
    val minutesToLeave: Long?,
    val travelMin: Int?,
    val bufferMin: Int,
    val nearestShelter: NearestShelter?,
    val reasons: List<String>,
)
