package app.lifeline.ui

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent as AIntent
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.lifeline.ai.ModelPrep
import app.lifeline.ai.Source
import app.lifeline.core.Intent
import app.lifeline.core.Level
import app.lifeline.core.SITUATIONS
import app.lifeline.data.Prefs
import app.lifeline.gateway.GatewayLog

private val LANG_NAMES = listOf("en" to "English", "si" to "සිංහල", "ta" to "தமிழ்")
private val WATER_ICON = listOf("🟫", "🦶", "🦵", "🧍", "🏠")
private val SIT_ICON = mapOf("home" to "🏠", "roof" to "🛖", "vehicle" to "🚗", "trapped" to "🚪", "landslide" to "⛰️", "injury" to "🩹", "other" to "❓")

fun levelColor(l: Level) = when (l) { Level.SAFE -> SafeC; Level.WATCH -> WatchC; Level.WARNING -> WarningC; Level.DANGER -> DangerC }

@Composable
fun SourceBadge(s: Source, ms: Long? = null) {
    val (bg, fg, label) = when (s) {
        Source.ON_DEVICE -> Triple(Color(0xFF052E16), Color(0xFF4ADE80), "on-device")
        Source.CLOUD -> Triple(Color(0xFF172554), Color(0xFF93C5FD), "cloud")
        Source.RULES -> Triple(Color(0xFF27272A), Color(0xFFD4D4D8), "no AI")
    }
    Text(label + (ms?.let { " · $it ms" } ?: ""), color = fg, fontSize = 12.sp, fontWeight = FontWeight.Bold,
        modifier = Modifier.background(bg, RoundedCornerShape(50)).padding(horizontal = 8.dp, vertical = 2.dp))
}

@Composable
fun BigButton(text: String, modifier: Modifier = Modifier, color: Color = MaterialTheme.colorScheme.primary, enabled: Boolean = true, onClick: () -> Unit) {
    Button(onClick, modifier.fillMaxWidth().heightIn(min = 60.dp), enabled = enabled, shape = RoundedCornerShape(14.dp), colors = ButtonDefaults.buttonColors(containerColor = color)) {
        Text(text, fontSize = 20.sp, fontWeight = FontWeight.Bold)
    }
}

@Composable
fun Counter(label: String, value: Int, min: Int = 0, onChange: (Int) -> Unit) {
    Row(Modifier.fillMaxWidth().padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(label, Modifier.weight(1f), fontSize = 18.sp)
        OutlinedButton({ onChange(maxOf(min, value - 1)) }, Modifier.size(56.dp).semantics { contentDescription = "fewer $label" }, contentPadding = PaddingValues(0.dp)) { Text("−", fontSize = 24.sp) }
        Text("$value", Modifier.width(48.dp), fontSize = 22.sp, fontWeight = FontWeight.ExtraBold, textAlign = androidx.compose.ui.text.style.TextAlign.Center)
        OutlinedButton({ onChange(value + 1) }, Modifier.size(56.dp).semantics { contentDescription = "more $label" }, contentPadding = PaddingValues(0.dp)) { Text("+", fontSize = 24.sp) }
    }
}

@Composable
fun Page(content: @Composable ColumnScope.() -> Unit) {
    Column(Modifier.fillMaxSize().safeDrawingPadding().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp), content = content)
}

// ------------------------------------------------------------------ Onboarding
@Composable
fun OnboardingScreen(ui: UiState, vm: AppViewModel) {
    var step by rememberSaveable { mutableIntStateOf(0) }
    val t = vm.t
    Page {
        when (step) {
            0 -> {
                Text(t("lang_title"), fontSize = 28.sp, fontWeight = FontWeight.Bold)
                LANG_NAMES.forEach { (code, name) -> BigButton(name, color = if (ui.lang == code) MaterialTheme.colorScheme.primary else Color(0xFF334155)) { vm.setLang(code); step = 1 } }
            }
            1 -> {
                Text(t("household_title"), fontSize = 28.sp, fontWeight = FontWeight.Bold)
                val h = ui.household
                Counter(t("people"), h.people, 1) { vm.setHousehold(h.copy(people = it)) }
                Counter(t("children"), h.children) { vm.setHousehold(h.copy(children = it)) }
                Counter(t("elderly"), h.elderly) { vm.setHousehold(h.copy(elderly = it)) }
                Counter(t("mobility"), h.mobilityImpaired) { vm.setHousehold(h.copy(mobilityImpaired = it)) }
                Counter(t("pets"), h.pets) { vm.setHousehold(h.copy(pets = it)) }
                BigButton(t("continue")) { step = 2 }
            }
            2 -> {
                Text(t("consent_title"), fontSize = 28.sp, fontWeight = FontWeight.Bold)
                Text(t("consent_body"), fontSize = 18.sp)
                BigButton(t("consent_yes")) { vm.setConsent(true); step = 3 }
                BigButton(t("consent_no"), color = Color(0xFF334155)) { vm.setConsent(false); step = 3 }
            }
            else -> {
                Text(t("prepare_title"), fontSize = 28.sp, fontWeight = FontWeight.Bold)
                Text(t("prepare_body"), fontSize = 18.sp)
                ModelStatusRow(ui.model)
                if (ui.model !is ModelPrep.Available) BigButton(t("prepare_btn"), color = Color(0xFF334155)) { vm.prepareModel() }
                DemoLocationPicker(ui, vm)
                BigButton(t("continue")) { vm.finishOnboarding() }
            }
        }
    }
}

@Composable
fun ModelStatusRow(m: ModelPrep) {
    Text(when (m) {
        ModelPrep.Available -> "On-device model: ready ✓"
        ModelPrep.Unavailable -> "On-device model: not available on this phone — Lifeline uses the cloud when online and the quick form offline."
        is ModelPrep.Downloading -> "On-device model: downloading… ${m.bytes / 1_000_000} MB"
        is ModelPrep.Failed -> "On-device model: ${m.reason}"
    }, color = Color(0xFF94A3B8))
}

@Composable
fun DemoLocationPicker(ui: UiState, vm: AppViewModel) {
    var open by remember { mutableStateOf(false) }
    val label = Prefs.DEMO_PLACES.firstOrNull { it.second == ui.demoPoint }?.first ?: "My GPS"
    Box {
        OutlinedButton({ open = true }, Modifier.fillMaxWidth()) { Text("📍 Demo location: $label") }
        DropdownMenu(open, { open = false }) {
            Prefs.DEMO_PLACES.forEach { (name, p) -> DropdownMenuItem({ Text(name) }, { vm.setDemoPoint(p); open = false }) }
            DropdownMenuItem({ Text("My GPS") }, { vm.setDemoPoint(null); open = false })
        }
    }
}

// ------------------------------------------------------------------ Home
@Composable
fun HomeScreen(ui: UiState, vm: AppViewModel, onSos: () -> Unit, onSettings: () -> Unit) {
    val t = vm.t
    val ctx = LocalContext.current
    Box(Modifier.fillMaxSize()) {
        Page {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("Lifeline", fontSize = 22.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
                Text(if (ui.online) "online" else "offline", color = if (ui.online) Color(0xFF4ADE80) else Color(0xFFFCA5A5), fontSize = 13.sp,
                    modifier = Modifier.background(if (ui.online) Color(0xFF052E16) else Color(0xFF450A0A), RoundedCornerShape(50)).padding(horizontal = 8.dp, vertical = 2.dp))
                TextButton(onSettings) { Text("⚙") }
            }
            val pack = ui.pack; val risk = ui.risk
            if (pack == null || risk == null) {
                Card(Modifier.fillMaxWidth()) { Column(Modifier.padding(16.dp)) { Text(t("no_event"), fontSize = 18.sp); Text(ui.point?.let { "%.3f, %.3f".format(it.lat, it.lng) } ?: "Waiting for location…", color = Color(0xFF94A3B8)) } }
            } else {
                val c = levelColor(risk.level)
                OutlinedCard(Modifier.fillMaxWidth(), border = BorderStroke(3.dp, c)) {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(t("level_${risk.level.name}"), fontSize = 26.sp, fontWeight = FontWeight.Black, color = if (risk.level == Level.WATCH || risk.level == Level.WARNING) Color(0xFF1C1917) else Color.White,
                                modifier = Modifier.background(c, RoundedCornerShape(10.dp)).padding(horizontal = 14.dp, vertical = 6.dp))
                            Spacer(Modifier.weight(1f)); Text(pack.eventName, color = Color(0xFF94A3B8), fontSize = 13.sp)
                        }
                        ui.explain?.let { e -> Text(e.title, fontSize = 22.sp, fontWeight = FontWeight.Bold); Text(e.body, fontSize = 17.sp); SourceBadge(e.source) }
                        if (risk.leaveBy != null && risk.minutesToLeave != null) {
                            val now = risk.minutesToLeave <= 0
                            Column(Modifier.fillMaxWidth().background(if (now) DangerC else MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(14.dp)).padding(14.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                                if (now) Text(t("leave_now"), fontSize = 40.sp, fontWeight = FontWeight.Black)
                                else { Text(t("leave_by")); Text(AppViewModel.fmtTime(risk.leaveBy), fontSize = 52.sp, fontWeight = FontWeight.Black); Text(AppViewModel.fmtDur(risk.minutesToLeave)) }
                            }
                        }
                        risk.etaMin?.let { Text(if (it > 0) "${t("impact_in")} ${AppViewModel.fmtDur(it)}" else t("impact_now"), color = Color(0xFF94A3B8)) }
                        risk.nearestShelter?.let { s ->
                            Row(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(14.dp)).padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
                                Text("↑", fontSize = 34.sp, fontWeight = FontWeight.Black, color = Color(0xFF4ADE80), modifier = Modifier.rotate(s.bearingDeg.toFloat()).padding(end = 12.dp))
                                Column(Modifier.weight(1f)) {
                                    Text(t("nearest_shelter"), fontSize = 12.sp, color = Color(0xFF94A3B8))
                                    Text(s.shelter.localizedName(ui.lang), fontWeight = FontWeight.Bold)
                                    Text("%.1f %s · ~%d %s".format(s.distanceKm, t("km"), risk.travelMin ?: 0, t("min")))
                                }
                                TextButton({ ctx.startActivity(AIntent(AIntent.ACTION_VIEW, Uri.parse("google.navigation:q=${s.shelter.lat},${s.shelter.lng}&mode=w"))) }) { Text("Go") }
                            }
                        }
                        if (risk.level != Level.SAFE) Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            listOf(Intent.EVACUATING to "im_leaving", Intent.STAYING to "im_staying", Intent.AT_SHELTER to "at_shelter").forEach { (i, k) ->
                                val sel = ui.intent == i
                                Button({ vm.setIntent(i) }, Modifier.weight(1f).heightIn(min = 56.dp), colors = ButtonDefaults.buttonColors(containerColor = if (sel) MaterialTheme.colorScheme.primary else Color(0xFF334155)), contentPadding = PaddingValues(4.dp)) { Text(t(k), fontSize = 13.sp, fontWeight = FontWeight.Bold) }
                            }
                        }
                    }
                }
                if (ui.steps.isNotEmpty()) Card(Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) { Text(t("guidance"), fontWeight = FontWeight.Bold, fontSize = 18.sp); SourceBadge(ui.stepsSource) }
                        Text(t("offline_badge"), fontSize = 12.sp, color = Color(0xFF94A3B8))
                        ui.steps.forEachIndexed { i, s -> Column { Text("${i + 1}. ${s.title}", fontWeight = FontWeight.Bold); Text(s.text) } }
                    }
                }
            }
            TextButton({ ctx.startActivity(AIntent(AIntent.ACTION_DIAL, Uri.parse("tel:117"))) }) { Text(t("call_emergency")) }
            Text(t("not_replacement"), fontSize = 12.sp, color = Color(0xFF94A3B8))
            Spacer(Modifier.height(100.dp))
        }
        Button(onSos, Modifier.align(Alignment.BottomEnd).padding(24.dp).size(96.dp).semantics { contentDescription = t("sos_title") }, shape = CircleShape,
            colors = ButtonDefaults.buttonColors(containerColor = DangerC)) { Text(t("sos"), fontSize = 24.sp, fontWeight = FontWeight.Black) }
    }
}

// ------------------------------------------------------------------ SOS
@Composable
fun SosScreen(ui: UiState, vm: AppViewModel, onBack: () -> Unit) {
    val t = vm.t
    val ctx = LocalContext.current
    val sos = ui.sos
    Page {
        Row(verticalAlignment = Alignment.CenterVertically) {
            TextButton(onBack) { Text("←", fontSize = 22.sp) }
            Text(t("sos_title"), fontSize = 22.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
            Button({ ctx.startActivity(AIntent(AIntent.ACTION_DIAL, Uri.parse("tel:117"))) }, colors = ButtonDefaults.buttonColors(containerColor = DangerC)) { Text("117") }
        }
        when (sos.stage) {
            SosStage.INPUT -> {
                HoldToTalk(ui.lang, t("hold_to_talk")) { vm.sosText((sos.text + " " + it).trim()) }
                OutlinedTextField(sos.text, vm::sosText, Modifier.fillMaxWidth(), label = { Text(t("or_type")) }, minLines = 3, textStyle = LocalTextStyle.current.copy(fontSize = 18.sp))
                val camera = rememberLauncherForActivityResult(ActivityResultContracts.TakePicturePreview()) { b: Bitmap? -> vm.sosPhoto(b?.let { scale(it) }) }
                OutlinedButton({ camera.launch(null) }, Modifier.fillMaxWidth()) { Text("📷 Photo" + if (sos.photo != null) " ✓" else "") }
                BigButton(if (sos.text.isBlank()) t("tap_form") else t("continue")) { vm.understand() }
            }
            SosStage.UNDERSTANDING -> Column(Modifier.fillMaxWidth().padding(40.dp), horizontalAlignment = Alignment.CenterHorizontally) { CircularProgressIndicator(); Spacer(Modifier.height(12.dp)); Text(t("understanding"), fontSize = 18.sp) }
            SosStage.CONFIRM -> {
                val f = sos.fields
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) { Text(t("check_details"), fontWeight = FontWeight.Bold, fontSize = 18.sp); SourceBadge(sos.source, sos.latencyMs) }
                sos.photoNote?.let { Text(it, color = Color(0xFF94A3B8)) }
                Question(t("q_people")) { listOf(1, 2, 3, 4, 5, 6, 8, 10).forEach { n -> Chip("$n", f.people == n) { vm.sosField(f.copy(people = n)) } } }
                Question(t("q_waterLevel")) { (0..4).forEach { w -> Chip("${WATER_ICON[w]}\n${t("water_$w")}", f.waterLevel == w) { vm.sosField(f.copy(waterLevel = w)) } } }
                Question(t("q_situation")) { SITUATIONS.forEach { s -> Chip("${SIT_ICON[s]}\n${t("sit_$s")}", f.situation == s) { vm.sosField(f.copy(situation = s)) } } }
                Question(t("q_injured")) { (0..3).forEach { n -> Chip(if (n == 0) t("none") else "$n", f.injured == n) { vm.sosField(f.copy(injured = n)) } } }
                Counter(t("children"), f.children ?: 0) { vm.sosField(f.copy(children = it)) }
                Counter(t("elderly"), f.elderly ?: 0) { vm.sosField(f.copy(elderly = it)) }
                Counter(t("mobility"), f.mobilityImpaired ?: 0) { vm.sosField(f.copy(mobilityImpaired = it)) }
                OutlinedTextField(f.landmark ?: "", { vm.sosField(f.copy(landmark = it.take(60))) }, Modifier.fillMaxWidth(), label = { Text(t("q_landmark")) })
                if (f.missing.isNotEmpty()) Text("Still unknown: ${f.missing.joinToString()}", color = WatchC)
                BigButton(t("send"), color = DangerC, enabled = ui.point != null) { vm.send() }
                if (ui.point == null) Text("Waiting for location…", color = WatchC)
            }
            SosStage.SENT -> {
                val number = vm.coordNumber()
                Channel("${t("channel_data")}: " + if (sos.delivered) "✓ ${t("delivered")}" else "⏳ ${t("queued")}", sos.delivered)
                Channel("${t("channel_sms")}: ${t("sms_ready")}", true) {
                    // User taps Send in their own SMS app — no SEND_SMS permission, no auto-send.
                    ctx.startActivity(AIntent(AIntent.ACTION_SENDTO, Uri.parse("smsto:$number")).putExtra("sms_body", sos.packet))
                }
                Channel("${t("channel_copy")}", true) { copy(ctx, sos.packet) }
                Channel("Family: send readable message", true) { ctx.startActivity(AIntent(AIntent.ACTION_SENDTO, Uri.parse("smsto:")).putExtra("sms_body", vm.familyText())) }
                if (sos.status in listOf("triaged", "assigned", "resolved")) Text("✓ ${t("help_aware")}", color = Color(0xFF4ADE80), fontWeight = FontWeight.Bold, fontSize = 18.sp)
                Text(sos.packet, fontFamily = FontFamily.Monospace, color = Color(0xFFA5F3FC), modifier = Modifier.fillMaxWidth().background(Color(0xFF020617), RoundedCornerShape(8.dp)).padding(10.dp))
                Text("${sos.packet.length} / 160 ${t("packet_chars")}", color = Color(0xFF94A3B8), fontSize = 12.sp)
                ui.pack?.guidance?.get(ui.lang)?.filter { "WAITING" in it.whenLevels }?.take(3)?.forEach { c -> Column { Text(c.title, fontWeight = FontWeight.Bold); Text(c.text) } }
            }
        }
    }
}

private fun scale(b: Bitmap): Bitmap { val k = minOf(1f, 768f / maxOf(b.width, b.height)); return Bitmap.createScaledBitmap(b, (b.width * k).toInt(), (b.height * k).toInt(), true) }
private fun copy(ctx: Context, s: String) = (ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(ClipData.newPlainText("Lifeline packet", s))

@Composable
private fun Channel(text: String, ok: Boolean, onClick: (() -> Unit)? = null) {
    Row(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(10.dp)).padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(width = 4.dp, height = 24.dp).background(if (ok) SafeC else WatchC))
        Spacer(Modifier.width(10.dp))
        Text(text, Modifier.weight(1f), fontSize = 16.sp)
        onClick?.let { TextButton(it) { Text("Open") } }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Question(label: String, content: @Composable () -> Unit) {
    Column { Text(label, fontWeight = FontWeight.Bold, fontSize = 17.sp); Spacer(Modifier.height(6.dp)); FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) { content() } }
}

@Composable
private fun Chip(label: String, selected: Boolean, onClick: () -> Unit) {
    FilterChip(selected, onClick, { Text(label, fontSize = 15.sp, fontWeight = FontWeight.Bold, textAlign = androidx.compose.ui.text.style.TextAlign.Center) }, Modifier.heightIn(min = 52.dp))
}

/** Hold-to-talk with the platform recognizer — on-device where available (API 31+), never the model. */
@Composable
private fun HoldToTalk(lang: String, label: String, onText: (String) -> Unit) {
    val ctx = LocalContext.current
    var listening by remember { mutableStateOf(false) }
    val rec = remember {
        if (Build.VERSION.SDK_INT >= 31 && SpeechRecognizer.isOnDeviceRecognitionAvailable(ctx)) SpeechRecognizer.createOnDeviceSpeechRecognizer(ctx)
        else if (SpeechRecognizer.isRecognitionAvailable(ctx)) SpeechRecognizer.createSpeechRecognizer(ctx) else null
    }
    DisposableEffect(rec) { onDispose { rec?.destroy() } }
    if (rec == null) return
    LaunchedEffect(rec) {
        rec.setRecognitionListener(object : RecognitionListener {
            override fun onResults(r: Bundle?) { listening = false; r?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.let(onText) }
            override fun onError(e: Int) { listening = false }
            override fun onReadyForSpeech(p: Bundle?) {}; override fun onBeginningOfSpeech() {}; override fun onRmsChanged(v: Float) {}
            override fun onBufferReceived(b: ByteArray?) {}; override fun onEndOfSpeech() {}; override fun onPartialResults(p: Bundle?) {}; override fun onEvent(t: Int, p: Bundle?) {}
        })
    }
    val locale = when (lang) { "si" -> "si-LK"; "ta" -> "ta-LK"; else -> "en-US" }
    Box(Modifier.fillMaxWidth().height(120.dp).background(if (listening) DangerC else MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(14.dp))
        .pointerInput(Unit) {
            detectTapGestures(onPress = {
                listening = true
                rec.startListening(AIntent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).putExtra(RecognizerIntent.EXTRA_LANGUAGE, locale).putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true))
                tryAwaitRelease()
                rec.stopListening()
            })
        }, contentAlignment = Alignment.Center) { Text("🎙️ $label", fontSize = 22.sp, fontWeight = FontWeight.ExtraBold) }
}

// ------------------------------------------------------------------ Settings
@Composable
fun SettingsScreen(ui: UiState, vm: AppViewModel, requestSms: () -> Unit, onBack: () -> Unit) {
    val t = vm.t
    val ctx = LocalContext.current
    Page {
        Row(verticalAlignment = Alignment.CenterVertically) { TextButton(onBack) { Text("←", fontSize = 22.sp) }; Text(t("settings"), fontSize = 22.sp, fontWeight = FontWeight.Bold) }
        Row { LANG_NAMES.forEach { (c, n) -> FilterChip(ui.lang == c, { vm.setLang(c) }, { Text(n) }, Modifier.padding(end = 8.dp)) } }
        DemoLocationPicker(ui, vm)
        Row(verticalAlignment = Alignment.CenterVertically) { Text(t("battery_mode"), Modifier.weight(1f)); Switch(ui.battery, vm::setBattery) }
        Row(verticalAlignment = Alignment.CenterVertically) { Text(t("consent_title"), Modifier.weight(1f)); Switch(ui.consent, vm::setConsent) }
        ModelStatusRow(ui.model)
        if (ui.model !is ModelPrep.Available) OutlinedButton({ vm.prepareModel() }) { Text(t("prepare_btn")) }
        OutlinedButton({ vm.reopenOnboarding() }) { Text("Household & onboarding") }
        HorizontalDivider()
        Text("AI eval (D1, 30 messages)", fontWeight = FontWeight.Bold)
        OutlinedButton({ vm.runEval() }) { Text("Run eval: on-device vs cloud") }
        ui.evalResult?.let { Text(it, fontFamily = FontFamily.Monospace) }
        HorizontalDivider()
        Text(t("gateway_mode"), fontWeight = FontWeight.Bold)
        Text("Demo only: forwards every received SMS to Firestore (sideloaded build, gateway account).", fontSize = 12.sp, color = Color(0xFF94A3B8))
        Row(verticalAlignment = Alignment.CenterVertically) { Text(t("gateway_mode"), Modifier.weight(1f)); Switch(ui.gatewayMode, { vm.setGateway(it); if (it) requestSms() }) }
        if (ui.gatewayMode) Text(GatewayLog.read(ctx).ifEmpty { "No SMS received yet." }, fontFamily = FontFamily.Monospace, fontSize = 12.sp)
    }
}
