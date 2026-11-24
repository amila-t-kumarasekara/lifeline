package app.lifeline.ai

import android.content.Context
import android.graphics.Bitmap
import android.os.SystemClock
import android.util.Log
import app.lifeline.core.Contract
import app.lifeline.data.Assets
import com.google.firebase.Firebase
import com.google.firebase.ai.GenerativeModel
import com.google.firebase.ai.InferenceMode
import com.google.firebase.ai.InferenceSource
import com.google.firebase.ai.OnDeviceConfig
import com.google.firebase.ai.ai
import com.google.firebase.ai.ondevice.DownloadStatus
import com.google.firebase.ai.ondevice.FirebaseAIOnDevice
import com.google.firebase.ai.ondevice.OnDeviceModelStatus
import com.google.firebase.ai.type.FirebaseAIException
import com.google.firebase.ai.type.GenerativeBackend
import com.google.firebase.ai.type.PublicPreviewAPI
import com.google.firebase.ai.type.Schema
import com.google.firebase.ai.type.content
import com.google.firebase.ai.type.generationConfig
import com.google.firebase.auth.auth
import com.google.firebase.firestore.firestore
import com.google.firebase.remoteconfig.remoteConfig
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map
import org.json.JSONObject

/**
 * Firebase AI Logic hybrid inference on Android: Gemini Nano (AICore) on device, Gemini in the cloud.
 * Same contract as web + iOS — prompts and JSON schemas from Remote Config, single-turn, ≤256 output
 * tokens on device, then deterministic fallbacks in the caller.
 */
enum class Source(val wire: String) { ON_DEVICE("on_device"), CLOUD("cloud"), RULES("rules") }

data class AiResult(val json: JSONObject, val source: Source, val latencyMs: Long, val model: String)

enum class Task(val prompt: String, val schema: String, val maxTokens: Int) {
    D1("d1_sos", "SosFields", 256),
    D2("d2_photo", "PhotoReading", 128),
    D3("d3_note", "NoteShort", 64),
    D4("d4_risk", "RiskExplanation", 200),
    D5("d5_guidance", "GuidanceSelection", 256),
}

sealed interface ModelPrep {
    data object Available : ModelPrep
    data object Unavailable : ModelPrep
    data class Downloading(val bytes: Long) : ModelPrep
    data class Failed(val reason: String) : ModelPrep
}

@OptIn(PublicPreviewAPI::class)
class HybridAi(private val ctx: Context, private val assets: Assets) {
    private val rc get() = Firebase.remoteConfig
    private val cache = HashMap<String, GenerativeModel>()

    fun prompt(task: Task): String = rc.getString("prompt_${task.prompt}").ifEmpty { assets.prompts.getString(task.prompt) }

    fun mode(task: Task): InferenceMode = when (rc.getString("mode_${task.name.lowercase()}")) {
        "ONLY_ON_DEVICE" -> InferenceMode.ONLY_ON_DEVICE
        "PREFER_IN_CLOUD" -> InferenceMode.PREFER_IN_CLOUD
        "ONLY_IN_CLOUD" -> InferenceMode.ONLY_IN_CLOUD
        else -> InferenceMode.PREFER_ON_DEVICE
    }

    private fun schemaJson(task: Task): JSONObject =
        runCatching { JSONObject(rc.getString("schemas")).getJSONObject(task.schema) }.getOrElse { assets.schemas.getJSONObject(task.schema) }

    /** Convert the shared JSON schema (OpenAPI subset) into the SDK's Schema type. */
    private fun toSchema(o: JSONObject): Schema {
        val desc = o.optString("description").ifEmpty { null }
        return when (o.optString("type")) {
            "object" -> {
                val props = o.optJSONObject("properties") ?: JSONObject()
                val required = o.optJSONArray("required")?.let { a -> (0 until a.length()).map { a.getString(it) } } ?: emptyList()
                val map = props.keys().asSequence().associateWith { toSchema(props.getJSONObject(it)) }
                Schema.obj(map, map.keys.filter { it !in required }, desc)
            }
            "array" -> Schema.array(toSchema(o.getJSONObject("items")), desc)
            "integer" -> Schema.integer(desc)
            "number" -> Schema.double(desc)
            "boolean" -> Schema.boolean(desc)
            else -> o.optJSONArray("enum")?.let { e -> Schema.enumeration((0 until e.length()).map { e.getString(it) }, desc) } ?: Schema.string(desc)
        }
    }

    fun model(task: Task, mode: InferenceMode = mode(task)): GenerativeModel {
        val cloudModel = rc.getString("cloud_model").ifEmpty { "gemini-3.5-flash-lite" }
        return cache.getOrPut("${task.name}:$mode:$cloudModel") {
            Firebase.ai(backend = GenerativeBackend.googleAI()).generativeModel(
                modelName = cloudModel,
                generationConfig = generationConfig {
                    responseMimeType = "application/json"
                    responseSchema = toSchema(schemaJson(task))
                    temperature = 0.1f
                    maxOutputTokens = task.maxTokens * 2
                },
                onDeviceConfig = OnDeviceConfig(mode = mode, maxOutputTokens = task.maxTokens, temperature = 0.1f),
            )
        }
    }

    suspend fun status(): OnDeviceModelStatus = runCatching { FirebaseAIOnDevice.checkStatus() }.getOrDefault(OnDeviceModelStatus.UNAVAILABLE)

    /** Onboarding "Prepare for offline": the on-device model is NOT downloaded automatically. */
    fun prepare(): Flow<ModelPrep> = FirebaseAIOnDevice.download().map { s ->
        when (s) {
            is DownloadStatus.DownloadInProgress -> ModelPrep.Downloading(s.totalBytesDownloaded)
            is DownloadStatus.DownloadCompleted -> ModelPrep.Available
            is DownloadStatus.DownloadFailed -> ModelPrep.Failed("download failed")
            else -> ModelPrep.Downloading(0)
        }
    }

    /**
     * Run one task; null means every model path failed and the caller uses its deterministic fallback.
     * AICore per-app quota → BUSY: retry with exponential backoff.
     */
    suspend fun run(task: Task, context: Any? = null, input: String? = null, lang: String? = null, image: Bitmap? = null, modeOverride: InferenceMode? = null): AiResult? {
        val text = Contract.render(prompt(task), context, input, lang)
        val mode = modeOverride ?: mode(task)
        val t0 = SystemClock.elapsedRealtime()
        var attempt = 0
        var result: AiResult? = null
        while (attempt < 3 && result == null) {
            try {
                val m = model(task, mode)
                val res = if (image != null) m.generateContent(content { image(image); text(text) }) else m.generateContent(text)
                val src = if (res.inferenceSource == InferenceSource.ON_DEVICE) Source.ON_DEVICE else Source.CLOUD
                val json = Contract.parseJsonLoose(res.text ?: "") ?: throw IllegalStateException("unparseable")
                result = AiResult(json, src, SystemClock.elapsedRealtime() - t0, if (src == Source.ON_DEVICE) "gemini-nano (aicore)" else rc.getString("cloud_model"))
            } catch (e: FirebaseAIException) {
                val busy = (e.message ?: "").contains("BUSY", ignoreCase = true)
                if ((e.message ?: "").contains("QUOTA", ignoreCase = true)) break // battery quota: drop to the tap form
                if (!busy) { Log.w(TAG, "${task.name} failed", e); break }
                delay(250L shl attempt)
            } catch (e: Exception) {
                Log.w(TAG, "${task.name} failed", e); break
            }
            attempt++
        }
        telemetry(task, result, mode, SystemClock.elapsedRealtime() - t0)
        return result
    }

    private fun telemetry(task: Task, r: AiResult?, mode: InferenceMode, ms: Long) {
        if (Firebase.auth.currentUser == null) return
        Firebase.firestore.collection("aiTelemetry").add(mapOf(
            "platform" to "android", "task" to task.name.lowercase(), "extractedBy" to (r?.source ?: Source.RULES).wire,
            "model" to (r?.model ?: ""), "latencyMs" to ms, "ok" to (r != null), "at" to System.currentTimeMillis(), "mode" to mode.toString(),
        ))
    }

    companion object { private const val TAG = "LifelineAI" }
}
