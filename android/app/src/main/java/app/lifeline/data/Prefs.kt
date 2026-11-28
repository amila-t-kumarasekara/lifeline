package app.lifeline.data

import android.content.Context
import app.lifeline.core.Household
import app.lifeline.core.Intent
import app.lifeline.core.LatLng
import app.lifeline.core.Level

class Prefs(ctx: Context) {
    private val sp = ctx.getSharedPreferences("lifeline", Context.MODE_PRIVATE)

    var onboarded: Boolean get() = sp.getBoolean("onboarded", false); set(v) = sp.edit().putBoolean("onboarded", v).apply()
    var lang: String get() = sp.getString("lang", "en")!!; set(v) = sp.edit().putString("lang", v).apply()
    var consent: Boolean get() = sp.getBoolean("consent", true); set(v) = sp.edit().putBoolean("consent", v).apply()
    var battery: Boolean get() = sp.getBoolean("battery", false); set(v) = sp.edit().putBoolean("battery", v).apply()
    var gatewayMode: Boolean get() = sp.getBoolean("gateway", false); set(v) = sp.edit().putBoolean("gateway", v).apply()
    var intent: Intent get() = Intent.entries.firstOrNull { it.wire == sp.getString("intent", "unknown") } ?: Intent.UNKNOWN
        set(v) = sp.edit().putString("intent", v.wire).apply()
    /** createdAt of the newest alert already shown as a system notification. */
    var alertNotifiedAt: Long get() = sp.getLong("alertNotifiedAt", 0L); set(v) = sp.edit().putLong("alertNotifiedAt", v).apply()
    var lastLevel: Level? get() = sp.getString("lastLevel", null)?.let { Level.valueOf(it) }; set(v) = sp.edit().putString("lastLevel", v?.name).apply()

    /** Cached risk pack JSON for the background worker (Firestore cache is not reachable from WorkManager cheaply). */
    var packJson: String? get() = sp.getString("pack", null); set(v) = sp.edit().putString("pack", v).apply()

    var household: Household
        get() = Household(sp.getInt("hh.people", 3), sp.getInt("hh.children", 1), sp.getInt("hh.elderly", 1), sp.getInt("hh.mobility", 1), sp.getInt("hh.pets", 0))
        set(h) = sp.edit().putInt("hh.people", h.people).putInt("hh.children", h.children).putInt("hh.elderly", h.elderly)
            .putInt("hh.mobility", h.mobilityImpaired).putInt("hh.pets", h.pets).apply()

    /** Demo location override (judges are not in Sri Lanka). null = real GPS. */
    var demoPoint: LatLng?
        get() = if (sp.contains("demo.lat")) LatLng(sp.getFloat("demo.lat", 0f).toDouble(), sp.getFloat("demo.lng", 0f).toDouble()) else null
        set(v) { if (v == null) sp.edit().remove("demo.lat").remove("demo.lng").apply() else sp.edit().putFloat("demo.lat", v.lat.toFloat()).putFloat("demo.lng", v.lng.toFloat()).apply() }

    var lastPoint: LatLng?
        get() = if (sp.contains("last.lat")) LatLng(sp.getFloat("last.lat", 0f).toDouble(), sp.getFloat("last.lng", 0f).toDouble()) else null
        set(v) { if (v != null) sp.edit().putFloat("last.lat", v.lat.toFloat()).putFloat("last.lng", v.lng.toFloat()).apply() }

    companion object {
        val DEMO_PLACES = listOf(
            "Kolonnawa (Kelani flood plain)" to LatLng(6.9445, 79.8990),
            "Kelaniya" to LatLng(6.9560, 79.9170),
            "Kandy (Hantana slopes)" to LatLng(7.2700, 80.6300),
            "Colombo Fort" to LatLng(6.9344, 79.8428),
            "Jaffna (outside the path)" to LatLng(9.6615, 80.0255),
        )
    }
}
