package app.lifeline.data

import android.content.Context
import app.lifeline.core.GuidanceCard
import org.json.JSONObject

/** Shared assets bundled from /shared (see app/build.gradle.kts sourceSets). */
class Assets(private val ctx: Context) {
    private fun json(name: String) = JSONObject(ctx.assets.open(name).bufferedReader().use { it.readText() })

    val strings: JSONObject by lazy { json("strings.json") }
    val prompts: JSONObject by lazy { json("prompts.json") }
    val schemas: JSONObject by lazy { json("schemas.json") }
    val evalSet: JSONObject by lazy { json("sos-eval.json") }
    private val cardsJson: JSONObject by lazy { json("cards.json") }

    fun t(lang: String, key: String): String =
        strings.optJSONObject(lang)?.optString(key)?.takeIf { it.isNotEmpty() } ?: strings.getJSONObject("en").optString(key, key)

    fun cards(lang: String): List<GuidanceCard> {
        val arr = cardsJson.getJSONArray("cards")
        return (0 until arr.length()).map { i ->
            val c = arr.getJSONObject(i)
            val l = c.optJSONObject(lang) ?: c.getJSONObject("en")
            val w = c.getJSONArray("when")
            GuidanceCard(c.getString("id"), (0 until w.length()).map { w.getString(it) }, c.getString("icon"), l.getString("title"), l.getString("text"))
        }
    }
}
