package app.lifeline.data

import android.content.Context
import app.lifeline.core.Alert
import app.lifeline.core.EventClock
import app.lifeline.core.GuidanceCard
import app.lifeline.core.Intent
import app.lifeline.core.LatLng
import app.lifeline.core.Level
import app.lifeline.core.Msg
import app.lifeline.core.PackShelter
import app.lifeline.core.PackZone
import app.lifeline.core.RiskPack
import app.lifeline.core.SosFields
import com.google.firebase.Firebase
import com.google.firebase.auth.FirebaseAuthInvalidUserException
import com.google.firebase.auth.auth
import com.google.firebase.firestore.FieldValue
import com.google.firebase.firestore.GeoPoint
import com.google.firebase.firestore.MetadataChanges
import com.google.firebase.firestore.Query
import com.google.firebase.firestore.SetOptions
import com.google.firebase.firestore.firestore
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withTimeout
import org.json.JSONArray
import org.json.JSONObject

data class ReportStatus(val pending: Boolean, val status: String?)

class Repo(private val ctx: Context, private val prefs: Prefs) {
    private val db get() = Firebase.firestore
    val uid: String? get() = Firebase.auth.currentUser?.uid

    suspend fun ensureSignedIn(): String {
        Firebase.auth.currentUser?.let { u ->
            // A user cached from another backend (e.g. a restarted emulator) can't refresh its token, which silently
            // stalls every Firestore read/write. Only drop it when the server says it's gone, never when offline.
            // Bounded: a slow network must never hold back the risk pack and alerts that start after this.
            try { withTimeout(8_000) { u.getIdToken(true).await() }; return u.uid }
            catch (e: FirebaseAuthInvalidUserException) { Firebase.auth.signOut() }
            catch (e: Exception) { return u.uid } // offline, timeout or transient: keep the cached user
        }
        return Firebase.auth.signInAnonymously().await().user!!.uid
    }

    /** Coarse location only (geohash-6 ≈ 1 km) — enough to target a risk pack. */
    fun syncProfile(point: LatLng?) {
        val u = uid ?: return
        val data = mutableMapOf<String, Any>(
            "lang" to prefs.lang, "household" to prefs.household.toMap(),
            "consent" to mapOf("shareLocationInDanger" to prefs.consent, "sharedAt" to System.currentTimeMillis()),
            "platform" to "android", "intent" to prefs.intent.wire, "updatedAt" to System.currentTimeMillis(),
        )
        point?.let { data["lastGeohash"] = Geohash.encode(it.lat, it.lng, 6); data["lastSeenAt"] = System.currentTimeMillis() }
        db.collection("users").document(u).set(data, SetOptions.merge())
    }

    fun addFcmToken(token: String) {
        val u = uid ?: return
        db.collection("users").document(u).set(mapOf("fcmTokens" to FieldValue.arrayUnion(token)), SetOptions.merge())
    }

    /**
     * Live warning inbox: a Firestore snapshot listener (persistent gRPC stream) on users/{uid}/alerts.
     * Open app → alert within ~1 s; offline → delivered from the server as soon as the connection is back.
     */
    fun alerts(): Flow<List<Alert>> = callbackFlow {
        val u = uid ?: run { trySend(emptyList()); close(); return@callbackFlow }
        val reg = db.collection("users").document(u).collection("alerts")
            .orderBy("createdAt", Query.Direction.DESCENDING).limit(10)
            .addSnapshotListener { s, _ ->
                trySend(s?.documents?.mapNotNull { d ->
                    val level = runCatching { Level.valueOf(d.getString("level") ?: "") }.getOrNull() ?: return@mapNotNull null
                    Alert(d.id, d.getString("source") ?: "risk", level, d.getString("title") ?: "", d.getString("body") ?: "",
                        d.getLong("createdAt") ?: 0L, d.getLong("seenAt"))
                } ?: emptyList())
            }
        awaitClose { reg.remove() }
    }

    fun markAlertSeen(id: String) {
        val u = uid ?: return
        db.collection("users").document(u).collection("alerts").document(id).update("seenAt", System.currentTimeMillis())
    }

    /** Risk pack listener; works offline from Firestore's persistent cache. Also mirrored to prefs for the worker. */
    fun riskPack(): Flow<RiskPack?> = callbackFlow {
        val u = uid ?: run { trySend(null); close(); return@callbackFlow }
        val reg = db.collection("users").document(u).collection("riskPack").document("current")
            .addSnapshotListener { s, _ ->
                val d = s?.data
                if (d == null) { trySend(null); return@addSnapshotListener }
                val json = JSONObject(d.mapValues { (_, v) -> toJsonable(v) })
                prefs.packJson = json.toString()
                trySend(parsePack(json))
            }
        awaitClose { reg.remove() }
    }

    fun reportStatus(id: String): Flow<ReportStatus> = callbackFlow {
        val reg = db.collection("reports").document(id).addSnapshotListener(MetadataChanges.INCLUDE) { s, _ ->
            if (s != null) trySend(ReportStatus(s.metadata.hasPendingWrites() || s.metadata.isFromCache, s.getString("status")))
        }
        awaitClose { reg.remove() }
    }

    /** Channel 1: Firestore write — queued locally while offline, delivered automatically when signal returns. */
    fun createReport(eventId: String, point: LatLng, accuracyM: Double, deviceCreatedAt: Long, fields: SosFields, rawText: String?, packet: String, extractedBy: String, model: String?, latencyMs: Long?): String {
        val ref = db.collection("reports").document()
        val raw = mutableMapOf<String, Any>("packet" to packet, "lang" to prefs.lang)
        rawText?.takeIf { it.isNotBlank() }?.let { raw["text"] = it }
        val ai = mutableMapOf<String, Any>("extractedBy" to extractedBy)
        model?.let { ai["model"] = it }; latencyMs?.let { ai["latencyMs"] = it }
        val doc = mutableMapOf(
            "eventId" to eventId, "source" to "app", "raw" to raw, "fields" to fields.toMap(),
            "point" to GeoPoint(point.lat, point.lng), "geohash" to Geohash.encode(point.lat, point.lng, 10),
            "accuracyM" to accuracyM.toInt(), "deviceCreatedAt" to deviceCreatedAt, "ai" to ai, "status" to "new",
        )
        uid?.let { doc["uid"] = it }
        ref.set(doc)
        return ref.id
    }

    /** Precise location to responders — only with consent and only while inside a zone. */
    fun shareLocation(eventId: String, point: LatLng, accuracyM: Double, level: Level, intent: Intent, eventTime: Long) {
        val u = uid ?: return
        if (!prefs.consent || level == Level.SAFE) return
        db.collection("locations").document(u).set(mapOf(
            "eventId" to eventId, "point" to GeoPoint(point.lat, point.lng), "geohash" to Geohash.encode(point.lat, point.lng, 10),
            "accuracyM" to accuracyM.toInt(), "level" to level.name, "intent" to intent.wire, "updatedAt" to eventTime,
            "expiresAt" to com.google.firebase.Timestamp(java.util.Date(System.currentTimeMillis() + 14L * 24 * 3600_000)),
        ))
    }

    companion object {
        fun toJsonable(v: Any?): Any? = when (v) {
            is Map<*, *> -> JSONObject(v.entries.associate { (k, x) -> k.toString() to toJsonable(x) })
            is List<*> -> JSONArray(v.map { toJsonable(it) })
            is GeoPoint -> JSONObject(mapOf("lat" to v.latitude, "lng" to v.longitude))
            is com.google.firebase.Timestamp -> v.toDate().time
            null -> JSONObject.NULL
            else -> v
        }

        fun parsePack(j: JSONObject): RiskPack {
            fun zones(a: JSONArray) = (0 until a.length()).map { i -> a.getJSONObject(i).let { z ->
                PackZone(z.getString("zoneId"), Level.valueOf(z.getString("level")), z.getString("hazard"), z.getString("geojson"), z.getLong("impactAt")) } }
            fun shelters(a: JSONArray) = (0 until a.length()).map { i -> a.getJSONObject(i).let { s ->
                PackShelter(s.getString("id"), s.getString("name"), s.optString("nameSi").ifEmpty { null }, s.optString("nameTa").ifEmpty { null }, s.getDouble("lat"), s.getDouble("lng")) } }
            val g = j.getJSONObject("guidance")
            val guidance = g.keys().asSequence().associateWith { l -> g.getJSONArray(l).let { a -> (0 until a.length()).map { i -> a.getJSONObject(i).let { c ->
                val w = c.getJSONArray("when"); GuidanceCard(c.getString("id"), (0 until w.length()).map { w.getString(it) }, c.getString("icon"), c.getString("title"), c.getString("text")) } } } }
            val m = j.getJSONObject("messages")
            val msgs = m.keys().asSequence().associateWith { l -> m.getJSONObject(l).let { Msg(it.getString("title"), it.getString("body")) } }
            val c = j.getJSONObject("clock")
            return RiskPack(
                j.getString("eventId"), j.getString("eventName"), j.optLong("version"), Level.valueOf(j.getString("level")),
                zones(j.getJSONArray("zones")), shelters(j.getJSONArray("shelters")), guidance, msgs,
                EventClock(c.getLong("realAnchor"), c.getLong("simAnchor"), c.getDouble("speed"), c.optBoolean("paused", false)),
                j.optString("localizedBy", "bundled"),
            )
        }
    }
}

object Geohash {
    private const val B32 = "0123456789bcdefghjkmnpqrstuvwxyz"
    fun encode(lat: Double, lng: Double, precision: Int): String {
        val la = doubleArrayOf(-90.0, 90.0); val lo = doubleArrayOf(-180.0, 180.0)
        val sb = StringBuilder(); var bit = 0; var ch = 0; var even = true
        while (sb.length < precision) {
            val r = if (even) lo else la; val v = if (even) lng else lat
            val mid = (r[0] + r[1]) / 2
            if (v >= mid) { ch = ch or (1 shl (4 - bit)); r[0] = mid } else r[1] = mid
            even = !even
            if (++bit == 5) { sb.append(B32[ch]); bit = 0; ch = 0 }
        }
        return sb.toString()
    }
}
