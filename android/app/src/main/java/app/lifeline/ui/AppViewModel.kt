package app.lifeline.ui

import android.annotation.SuppressLint
import android.app.Application
import android.graphics.Bitmap
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Looper
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import app.lifeline.LifelineApp
import app.lifeline.ai.ModelPrep
import app.lifeline.ai.Source
import app.lifeline.ai.Task
import app.lifeline.core.Alert
import app.lifeline.core.Contract
import app.lifeline.core.Household
import app.lifeline.core.Intent
import app.lifeline.core.LatLng
import app.lifeline.core.Level
import app.lifeline.core.Packet
import app.lifeline.core.PacketCodec
import app.lifeline.core.Risk
import app.lifeline.core.RiskConfig
import app.lifeline.core.RiskPack
import app.lifeline.core.RiskState
import app.lifeline.core.SosFields
import app.lifeline.work.LocationWorker
import com.google.android.gms.location.LocationCallback
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationResult
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import com.google.firebase.Firebase
import com.google.firebase.ai.InferenceMode
import com.google.firebase.messaging.messaging
import com.google.firebase.remoteconfig.remoteConfig
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await
import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone

data class Explain(val title: String, val body: String, val source: Source)
data class Step(val cardId: String, val title: String, val text: String)

enum class SosStage { INPUT, UNDERSTANDING, CONFIRM, SENT }

data class SosState(
    val stage: SosStage = SosStage.INPUT,
    val text: String = "",
    val photo: Bitmap? = null,
    val fields: SosFields = SosFields(missing = listOf("people", "injured", "waterLevel", "situation")),
    val source: Source = Source.RULES,
    val latencyMs: Long? = null,
    val photoNote: String? = null,
    val reportId: String? = null,
    val packet: String = "",
    val delivered: Boolean = false,
    val status: String? = null,
)

data class UiState(
    val onboarded: Boolean,
    val lang: String,
    val household: Household,
    val consent: Boolean,
    val intent: Intent,
    val battery: Boolean,
    val demoPoint: LatLng?,
    val point: LatLng? = null,
    val accuracy: Double = 50.0,
    val pack: RiskPack? = null,
    val alert: Alert? = null,
    val risk: RiskState? = null,
    val explain: Explain? = null,
    val steps: List<Step> = emptyList(),
    val stepsSource: Source = Source.RULES,
    val online: Boolean = true,
    val model: ModelPrep = ModelPrep.Unavailable,
    val sos: SosState = SosState(),
    val gatewayMode: Boolean = false,
    val evalResult: String? = null,
)

@OptIn(com.google.firebase.ai.type.PublicPreviewAPI::class)
class AppViewModel(application: Application) : AndroidViewModel(application) {
    private val app = application as LifelineApp
    private val prefs = app.prefs
    private val repo = app.repo
    private val ai = app.ai
    val t: (String) -> String = { key -> app.assetsRepo.t(_ui.value.lang, key) }

    private val _ui = MutableStateFlow(UiState(prefs.onboarded, prefs.lang, prefs.household, prefs.consent, prefs.intent, prefs.battery, prefs.demoPoint, gatewayMode = prefs.gatewayMode))
    val ui: StateFlow<UiState> = _ui.asStateFlow()

    private var lastExplainKey: String? = null
    private var reportJob: Job? = null

    init {
        viewModelScope.launch {
            runCatching { repo.ensureSignedIn() }
            // Push token in parallel: a slow or unavailable FCM must never delay the profile sync, alerts or risk pack.
            launch { runCatching { withTimeout(60_000) { repo.addFcmToken(Firebase.messaging.token.await()) } } }
            repo.syncProfile(_ui.value.demoPoint ?: prefs.lastPoint)
            launch { repo.alerts().collect(::onAlerts) }
            repo.riskPack().collect { p -> _ui.update { it.copy(pack = p) }; reevaluate() }
        }
        viewModelScope.launch { _ui.update { it.copy(model = when (ai.status().toString()) { "AVAILABLE" -> ModelPrep.Available; "DOWNLOADING" -> ModelPrep.Downloading(0); else -> ModelPrep.Unavailable }) } }
        // Offline risk loop: every 30 s re-evaluate GPS against cached zones (no network, no model).
        viewModelScope.launch { while (true) { reevaluate(); delay(if (_ui.value.battery) 120_000 else 30_000) } }
        watchConnectivity()
        startLocationUpdates()
    }

    // ---------- live alerts ----------
    private val dismissedAlerts = mutableSetOf<String>()

    private fun onAlerts(rows: List<Alert>) {
        val now = System.currentTimeMillis()
        val since = maxOf(prefs.alertNotifiedAt, now - 6 * 3600_000L) // older ones were covered by FCM
        rows.filter { it.createdAt > since && it.seenAt == null }.maxByOrNull { it.createdAt }?.let { a ->
            prefs.alertNotifiedAt = a.createdAt
            val broadcast = a.source == "broadcast"
            LocationWorker.notifyLevel(app, if (broadcast) t("level_${a.level.name}") else "", a.title, a.body,
                if (broadcast) LocationWorker.ID_BROADCAST else LocationWorker.ID_RISK)
        }
        _ui.update { s -> s.copy(alert = rows.firstOrNull { it.seenAt == null && it.id !in dismissedAlerts && now - it.createdAt < 24 * 3600_000L }) }
    }

    fun dismissAlert(id: String) {
        dismissedAlerts += id
        repo.markAlertSeen(id)
        _ui.update { s -> if (s.alert?.id == id) s.copy(alert = null) else s }
    }

    // ---------- connectivity ----------
    private fun watchConnectivity() {
        val cm = app.getSystemService(ConnectivityManager::class.java)
        val online = cm.activeNetwork?.let { cm.getNetworkCapabilities(it)?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) } == true
        _ui.update { it.copy(online = online) }
        cm.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) { _ui.update { it.copy(online = true) } }
            override fun onLost(network: Network) { _ui.update { it.copy(online = false) } }
        })
    }

    // ---------- location ----------
    private val locationCallback = object : LocationCallback() {
        override fun onLocationResult(r: LocationResult) {
            val l = r.lastLocation ?: return
            if (_ui.value.demoPoint != null) return
            val p = LatLng(l.latitude, l.longitude)
            prefs.lastPoint = p
            _ui.update { it.copy(point = p, accuracy = l.accuracy.toDouble()) }
            reevaluate()
        }
    }

    @SuppressLint("MissingPermission")
    fun startLocationUpdates() {
        _ui.value.demoPoint?.let { d -> _ui.update { it.copy(point = d, accuracy = 15.0) }; return }
        runCatching {
            val req = LocationRequest.Builder(if (prefs.battery) Priority.PRIORITY_BALANCED_POWER_ACCURACY else Priority.PRIORITY_HIGH_ACCURACY, if (prefs.battery) 300_000 else 120_000).build()
            LocationServices.getFusedLocationProviderClient(app).requestLocationUpdates(req, locationCallback, Looper.getMainLooper())
        }
        prefs.lastPoint?.let { p -> _ui.update { it.copy(point = p) } }
    }

    override fun onCleared() { LocationServices.getFusedLocationProviderClient(app).removeLocationUpdates(locationCallback) }

    // ---------- risk ----------
    private fun riskConfig() = RiskConfig(
        bufferDefaultMin = Firebase.remoteConfig.getLong("risk_buffer_min_default").toInt().takeIf { it > 0 } ?: 60,
        bufferVulnerableMin = Firebase.remoteConfig.getLong("risk_buffer_min_vulnerable").toInt().takeIf { it > 0 } ?: 120,
    )

    private fun reevaluate() {
        val s = _ui.value
        val pack = s.pack ?: return
        val point = s.point ?: return
        val risk = Risk.evaluate(point, s.household, pack.zones, pack.shelters, pack.clock.now(), riskConfig())
        val prev = prefs.lastLevel
        _ui.update { it.copy(risk = risk) }
        if (Risk.isEscalation(prev, risk.level)) {
            val m = pack.messages[s.lang] ?: pack.messages["en"]
            LocationWorker.notifyLevel(app, t("level_${risk.level.name}"), m?.title ?: pack.eventName, m?.body ?: "")
        }
        prefs.lastLevel = risk.level
        if (risk.level != Level.SAFE) repo.shareLocation(pack.eventId, point, s.accuracy, risk.level, s.intent, pack.clock.now())
        val key = "${risk.level}|${s.lang}|${risk.zoneId}|${pack.version}"
        if (key != lastExplainKey) { lastExplainKey = key; explainAndGuide(pack, risk) }
    }

    private fun onDeviceLangOk(lang: String) =
        runCatching { JSONArray(Firebase.remoteConfig.getString("ondevice_langs")) }.getOrNull()?.let { a -> (0 until a.length()).any { a.getString(it) == lang } } ?: (lang == "en")

    private fun explainAndGuide(pack: RiskPack, risk: RiskState) = viewModelScope.launch {
        val s = _ui.value
        val fallback = pack.messages[s.lang] ?: pack.messages["en"]
        _ui.update { it.copy(explain = fallback?.let { m -> Explain(m.title, m.body, Source.RULES) }) }
        val cards = (pack.guidance[s.lang] ?: pack.guidance["en"] ?: emptyList()).filter { risk.level.name in it.whenLevels }.take(6)
        _ui.update { it.copy(steps = cards.take(4).map { c -> Step(c.id, c.title, c.text) }, stepsSource = Source.RULES) }
        if (!onDeviceLangOk(s.lang)) return@launch // si/ta: cloud-prepared pack text (plan §12)

        // D4 — plain-language risk explanation, on device first.
        val ctx = JSONObject(mapOf(
            "level" to risk.level.name, "hazard" to risk.hazard, "etaMin" to risk.etaMin, "minutesToLeave" to risk.minutesToLeave,
            "leaveByLocal" to risk.leaveBy?.let { fmtTime(it) }, "shelter" to risk.nearestShelter?.shelter?.name,
            "shelterKm" to risk.nearestShelter?.distanceKm?.let { "%.1f".format(it) }, "reasons" to JSONArray(risk.reasons),
            "household" to JSONObject(s.household.toMap()), "officialMessage" to fallback?.body,
        ))
        ai.run(Task.D4, context = ctx, lang = "English")?.let { r ->
            val title = r.json.optString("title"); val body = r.json.optString("body")
            if (title.isNotBlank() && body.isNotBlank()) _ui.update { it.copy(explain = Explain(title.take(80), body.take(300), r.source)) }
        }
        // D5 — pick + personalize vetted cards; drop any step whose cardId wasn't given.
        if (cards.isNotEmpty()) {
            val input = JSONArray(cards.map { JSONObject(mapOf("id" to it.id, "title" to it.title, "text" to it.text)) }).toString()
            val sit = JSONObject(mapOf("level" to risk.level.name, "hazard" to risk.hazard, "household" to JSONObject(s.household.toMap()), "minutesToLeave" to risk.minutesToLeave, "intent" to s.intent.wire))
            ai.run(Task.D5, context = sit, input = input)?.let { r ->
                val steps = Contract.filterGuidance(r.json, cards)
                if (steps.isNotEmpty()) _ui.update { it.copy(steps = steps.map { (id, tx) -> Step(id, cards.first { c -> c.id == id }.title, tx) }, stepsSource = r.source) }
            }
        }
    }

    // ---------- settings / onboarding ----------
    fun setLang(l: String) { prefs.lang = l; _ui.update { it.copy(lang = l) }; lastExplainKey = null; repo.syncProfile(_ui.value.point); reevaluate() }
    fun setHousehold(h: Household) { prefs.household = h; _ui.update { it.copy(household = h) } }
    fun setConsent(c: Boolean) { prefs.consent = c; _ui.update { it.copy(consent = c) } }
    fun setIntent(i: Intent) { prefs.intent = i; _ui.update { it.copy(intent = i) }; repo.syncProfile(_ui.value.point); reevaluate() }
    fun setBattery(b: Boolean) { prefs.battery = b; _ui.update { it.copy(battery = b) } }
    fun setGateway(g: Boolean) { prefs.gatewayMode = g; _ui.update { it.copy(gatewayMode = g) } }
    fun setDemoPoint(p: LatLng?) {
        prefs.demoPoint = p
        _ui.update { it.copy(demoPoint = p, point = p ?: prefs.lastPoint) }
        repo.syncProfile(p ?: prefs.lastPoint); startLocationUpdates(); reevaluate()
    }
    fun finishOnboarding() { prefs.onboarded = true; _ui.update { it.copy(onboarded = true) }; repo.syncProfile(_ui.value.point) }
    fun reopenOnboarding() { prefs.onboarded = false; _ui.update { it.copy(onboarded = false) } }

    fun prepareModel() = viewModelScope.launch {
        runCatching { ai.prepare().collect { p -> _ui.update { it.copy(model = p) } } }
            .onFailure { e -> _ui.update { it.copy(model = ModelPrep.Failed(e.message ?: "failed")) } }
    }

    // ---------- SOS ----------
    fun sosText(s: String) = _ui.update { it.copy(sos = it.sos.copy(text = s)) }
    fun sosPhoto(b: Bitmap?) = _ui.update { it.copy(sos = it.sos.copy(photo = b)) }
    fun sosReset() { reportJob?.cancel(); _ui.update { it.copy(sos = SosState()) } }
    fun sosField(f: SosFields) = _ui.update { it.copy(sos = it.sos.copy(fields = f.normalized())) }

    private var createdAt = 0L

    fun understand() = viewModelScope.launch {
        val s = _ui.value
        createdAt = s.pack?.clock?.now() ?: System.currentTimeMillis()
        _ui.update { it.copy(sos = it.sos.copy(stage = SosStage.UNDERSTANDING)) }
        val text = s.sos.text.trim()
        var fields: SosFields? = null
        var source = Source.RULES; var latency: Long? = null
        if (text.isNotEmpty() && (onDeviceLangOk(s.lang) || s.online)) {
            val ctx = JSONObject(mapOf("householdDefaults" to JSONObject(mapOf("people" to s.household.people, "children" to s.household.children, "elderly" to s.household.elderly, "mobilityImpaired" to s.household.mobilityImpaired))))
            ai.run(Task.D1, context = ctx, input = text)?.let { r -> Contract.coerceSosFields(r.json)?.let { fields = it; source = r.source; latency = r.latencyMs } }
        }
        var f = fields ?: if (text.isNotEmpty()) Contract.rulesExtract(text) else SosFields(missing = listOf("people", "injured", "waterLevel", "situation"))
        f = Contract.withHouseholdDefaults(f, s.household)
        var photoNote: String? = null
        // D2 — photo → water level (Bitmap on-device on Android).
        s.sos.photo?.takeIf { Firebase.remoteConfig.getBoolean("feature_photo") }?.let { bmp ->
            ai.run(Task.D2, image = bmp)?.let { r ->
                val wl = r.json.optInt("waterLevel", -1).coerceIn(-1, 4)
                if (wl >= 0) {
                    photoNote = "Photo: water ${t("water_$wl")} (${r.source.wire})"
                    if (f.waterLevel == null || wl > f.waterLevel!!) f = f.copy(waterLevel = wl).normalized()
                }
            }
        }
        _ui.update { it.copy(sos = it.sos.copy(stage = SosStage.CONFIRM, fields = f, source = source, latencyMs = latency, photoNote = photoNote)) }
    }

    fun send() = viewModelScope.launch {
        val s = _ui.value
        val point = s.point ?: return@launch
        val f = s.sos.fields
        val raw = s.sos.text.trim()
        // D3 — note ≤ 40 ASCII for the SMS packet.
        var note = f.landmark?.let { PacketCodec.sanitizeNote(it) } ?: ""
        if (raw.isNotEmpty()) {
            val ascii = PacketCodec.sanitizeNote(raw)
            note = if (raw.length <= 40 && ascii == raw) ascii
            else ai.run(Task.D3, input = raw)?.json?.optString("note")?.takeIf { it.isNotBlank() }?.let { PacketCodec.sanitizeNote(it) } ?: note.ifEmpty { ascii }
        }
        val packet = PacketCodec.encode(Packet('R', point.lat, point.lng, s.accuracy, createdAt, f.people, f.children, f.elderly, f.mobilityImpaired, f.injured, f.waterLevel, f.situation, note))
        val id = repo.createReport(s.pack?.eventId ?: "none", point, s.accuracy, createdAt, f.copy(note = note), raw, packet, s.sos.source.wire,
            when (s.sos.source) { Source.ON_DEVICE -> "gemini-nano (aicore)"; Source.CLOUD -> Firebase.remoteConfig.getString("cloud_model"); else -> null }, s.sos.latencyMs)
        _ui.update { it.copy(sos = it.sos.copy(stage = SosStage.SENT, reportId = id, packet = packet)) }
        reportJob?.cancel()
        reportJob = viewModelScope.launch { repo.reportStatus(id).collect { st -> _ui.update { it.copy(sos = it.sos.copy(delivered = !st.pending, status = st.status)) } } }
    }

    fun coordNumber(): String = Firebase.remoteConfig.getString("coord_sms_number")
    fun familyText(): String = runCatching { PacketCodec.humanReadable(PacketCodec.decode(_ui.value.sos.packet)) }.getOrDefault("")

    // ---------- eval (on-device vs cloud on this phone) ----------
    fun runEval() = viewModelScope.launch {
        val cases = app.assetsRepo.evalSet.getJSONArray("cases")
        var dev = 0.0; var devN = 0; var cloud = 0.0; var cloudN = 0; var rules = 0.0
        val devMs = mutableListOf<Long>(); val cloudMs = mutableListOf<Long>()
        for (i in 0 until cases.length()) {
            val c = cases.getJSONObject(i); val exp = c.getJSONObject("expected"); val text = c.getString("text")
            rules += Contract.score(exp, Contract.rulesExtract(text))
            ai.run(Task.D1, JSONObject(mapOf("householdDefaults" to JSONObject())), text, modeOverride = InferenceMode.ONLY_ON_DEVICE)?.let { r ->
                Contract.coerceSosFields(r.json)?.let { dev += Contract.score(exp, it); devN++; devMs += r.latencyMs } }
            ai.run(Task.D1, JSONObject(mapOf("householdDefaults" to JSONObject())), text, modeOverride = InferenceMode.ONLY_IN_CLOUD)?.let { r ->
                Contract.coerceSosFields(r.json)?.let { cloud += Contract.score(exp, it); cloudN++; cloudMs += r.latencyMs } }
            _ui.update { it.copy(evalResult = "Running ${i + 1}/${cases.length()}…") }
        }
        fun pct(x: Double, n: Int) = if (n == 0) "—" else "${(100 * x / n).toInt()}% (n=$n)"
        fun p50(l: List<Long>) = l.sorted().getOrNull(l.size / 2)?.let { "$it ms" } ?: "—"
        _ui.update { it.copy(evalResult = "Rules: ${pct(rules, cases.length())}\nOn-device: ${pct(dev, devN)} · p50 ${p50(devMs)}\nCloud: ${pct(cloud, cloudN)} · p50 ${p50(cloudMs)}") }
    }

    companion object {
        fun fmtTime(t: Long): String = SimpleDateFormat("HH:mm", Locale.UK).apply { timeZone = TimeZone.getTimeZone("Asia/Colombo") }.format(t)
        fun fmtDur(min: Long): String { val m = kotlin.math.abs(min); return if (m >= 60) "${m / 60}h ${"%02d".format(m % 60)}m" else "${m}m" }
    }
}
