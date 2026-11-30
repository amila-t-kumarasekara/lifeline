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
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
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

@Composable
fun SourceBadge(s: Source, ms: Long? = null) {
    val (fg, label) = when (s) {
        Source.ON_DEVICE -> Color(0xFF4ADE80) to "on-device"
        Source.CLOUD -> Color(0xFF93C5FD) to "cloud"
        Source.RULES -> Color(0xFFD4D4D8) to "no AI"
    }
    DotChip(label + (ms?.let { " · $it ms" } ?: ""), fg)
}

@Composable
fun Page(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    Column(modifier.fillMaxSize().safeDrawingPadding().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp), content = content)
}

@Composable
private fun TopBar(title: String? = null, onBack: (() -> Unit)? = null, trailing: @Composable RowScope.() -> Unit = {}) {
    Row(Modifier.fillMaxWidth().padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        if (onBack != null) {
            Box(Modifier.size(40.dp).clip(CircleShape).background(LL.Panel2).clickable(role = Role.Button, onClickLabel = "back", onClick = onBack), contentAlignment = Alignment.Center) { Text("←", fontSize = 20.sp) }
        }
        if (title != null) Text(title, Modifier.weight(1f).semantics { heading() }, style = MaterialTheme.typography.titleLarge)
        else Box(Modifier.weight(1f)) { Brand() }
        trailing()
    }
}

@Composable
private fun ScreenTitle(text: String, sub: String? = null) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(top = 8.dp, bottom = 4.dp)) {
        Text(text, style = MaterialTheme.typography.headlineMedium, modifier = Modifier.semantics { heading() })
        sub?.let { Text(it, color = LL.Muted, fontSize = 16.sp, lineHeight = 23.sp) }
    }
}

// ------------------------------------------------------------------ Onboarding
@Composable
fun OnboardingScreen(ui: UiState, vm: AppViewModel) {
    var step by rememberSaveable { mutableIntStateOf(0) }
    val t = vm.t
    Page {
        Box(Modifier.fillMaxWidth().padding(top = 8.dp), contentAlignment = Alignment.Center) { Brand() }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterHorizontally)) {
            (0..3).forEach { i ->
                val w by animateFloatAsState(if (i == step) 28f else 8f, label = "dot")
                Box(Modifier.height(8.dp).width(w.dp).clip(CircleShape).background(if (i == step) LL.Primary else LL.Panel3))
            }
        }
        AnimatedContent(step, transitionSpec = { (fadeIn() + slideInVertically { it / 12 }) togetherWith fadeOut() }, label = "step") { s ->
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                when (s) {
                    0 -> {
                        ScreenTitle(t("lang_title"))
                        LANG_NAMES.forEach { (code, name) -> ChoiceRow(name, ui.lang == code) { vm.setLang(code); step = 1 } }
                    }
                    1 -> {
                        ScreenTitle(t("household_title"))
                        val h = ui.household
                        Stepper(t("people"), h.people, 1) { vm.setHousehold(h.copy(people = it)) }
                        Stepper(t("children"), h.children) { vm.setHousehold(h.copy(children = it)) }
                        Stepper(t("elderly"), h.elderly) { vm.setHousehold(h.copy(elderly = it)) }
                        Stepper(t("mobility"), h.mobilityImpaired) { vm.setHousehold(h.copy(mobilityImpaired = it)) }
                        Stepper(t("pets"), h.pets) { vm.setHousehold(h.copy(pets = it)) }
                        Spacer(Modifier.height(6.dp))
                        PrimaryButton(t("continue")) { step = 2 }
                    }
                    2 -> {
                        ScreenTitle(t("consent_title"), t("consent_body"))
                        ChoiceRow(t("consent_yes"), ui.consent) { vm.setConsent(true); step = 3 }
                        ChoiceRow(t("consent_no"), !ui.consent) { vm.setConsent(false); step = 3 }
                    }
                    else -> {
                        ScreenTitle(t("prepare_title"), t("prepare_body"))
                        LCard(padding = PaddingValues(16.dp)) { ModelStatusRow(ui.model) }
                        if (ui.model !is ModelPrep.Available) SecondaryButton(t("prepare_btn")) { vm.prepareModel() }
                        DemoLocationPicker(ui, vm)
                        Spacer(Modifier.height(6.dp))
                        PrimaryButton(t("continue")) { vm.finishOnboarding() }
                    }
                }
            }
        }
    }
}

@Composable
fun ModelStatusRow(m: ModelPrep) {
    val (fg, text) = when (m) {
        ModelPrep.Available -> LL.GoodText to "On-device model ready"
        ModelPrep.Unavailable -> LL.Muted to "On-device model not available on this phone. Lifeline uses the cloud when online and the quick form offline."
        is ModelPrep.Downloading -> LL.Warn to "Downloading on-device model… ${m.bytes / 1_000_000} MB"
        is ModelPrep.Failed -> DangerC to "On-device model: ${m.reason}"
    }
    Row(verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Box(Modifier.padding(top = 7.dp).size(8.dp).clip(CircleShape).background(fg))
        Text(text, color = LL.Text2, fontSize = 15.sp)
    }
}

@Composable
fun DemoLocationPicker(ui: UiState, vm: AppViewModel, inGroup: Boolean = false) {
    var open by remember { mutableStateOf(false) }
    val label = Prefs.DEMO_PLACES.firstOrNull { it.second == ui.demoPoint }?.first ?: "My GPS"
    Box {
        if (inGroup) ListRow("📍 Location", first = true, subtitle = label, onClick = { open = true })
        else RowGroup { ListRow("📍 Demo location", first = true, subtitle = label, onClick = { open = true }) }
        DropdownMenu(open, { open = false }, containerColor = LL.Panel2) {
            Prefs.DEMO_PLACES.forEach { (name, p) -> DropdownMenuItem({ Text(name) }, { vm.setDemoPoint(p); open = false }) }
            DropdownMenuItem({ Text("My GPS") }, { vm.setDemoPoint(null); open = false })
        }
    }
}

// ------------------------------------------------------------------ Home
/** Live warning from users/{uid}/alerts (official broadcast or risk escalation). */
@Composable
fun AlertBanner(a: app.lifeline.core.Alert, t: (String) -> String, onDismiss: () -> Unit) {
    val c = levelColor(a.level)
    val shape = RoundedCornerShape(LL.Radius)
    Row(Modifier.fillMaxWidth().clip(shape)
        .background(Brush.linearGradient(listOf(c.copy(alpha = .22f), LL.Panel), start = Offset.Zero, end = Offset(900f, 600f)))
        .border(1.dp, c.copy(alpha = .55f), shape)
        .semantics { contentDescription = "Warning: ${a.title}" }) {
        Box(Modifier.width(4.dp).fillMaxHeight().background(c))
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                LevelPill(a.level, t("level_${a.level.name}"), small = true)
                Spacer(Modifier.width(10.dp))
                Text(if (a.source == "broadcast") "Official warning" else "Risk alert", color = LL.Muted, fontSize = 13.sp, modifier = Modifier.weight(1f))
                Text(AppViewModel.fmtTime(a.createdAt), color = LL.Muted, fontSize = 13.sp, style = Numeric)
            }
            Text(a.title.removePrefix("${a.level.name} · "), fontWeight = FontWeight.Bold, fontSize = 18.sp)
            Text(a.body, color = LL.Text2)
            Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.CenterEnd) {
                Box(Modifier.clip(CircleShape).background(LL.Panel3).clickable(role = Role.Button, onClick = onDismiss).padding(horizontal = 18.dp, vertical = 8.dp)) { Text("OK", fontWeight = FontWeight.SemiBold) }
            }
        }
    }
}

@Composable
fun HomeScreen(ui: UiState, vm: AppViewModel, onSos: () -> Unit, onSettings: () -> Unit) {
    val t = vm.t
    val ctx = LocalContext.current
    val level = ui.risk?.level ?: Level.SAFE
    val glow by animateColorAsState(levelColor(level), label = "glow")
    Column(Modifier.fillMaxSize().levelGlow(glow)) {
        // The dock owns the bottom inset, so the page above it stops at the dock instead of running under it.
        Page(Modifier.weight(1f).consumeWindowInsets(WindowInsets.navigationBars)) {
            TopBar {
                DotChip(if (ui.online) "online" else "offline", if (ui.online) LL.GoodText else Color(0xFFFCA5A5))
                Box(Modifier.size(40.dp).clip(CircleShape).background(LL.Panel2).clickable(role = Role.Button, onClickLabel = t("settings"), onClick = onSettings), contentAlignment = Alignment.Center) { Text("⚙", fontSize = 18.sp) }
            }
            ui.alert?.let { AlertBanner(it, t) { vm.dismissAlert(it.id) } }
            val pack = ui.pack; val risk = ui.risk
            if (pack == null || risk == null) {
                RiskCard(Level.SAFE) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        LevelPill(Level.SAFE, "✓ " + t("level_SAFE"))
                        Spacer(Modifier.weight(1f))
                        Text(ui.point?.let { "%.3f, %.3f".format(it.lat, it.lng) } ?: "Waiting for location…", color = LL.Muted, fontSize = 13.sp, style = Numeric)
                    }
                    Text(t("no_event"), style = MaterialTheme.typography.titleLarge)
                    Text("Lifeline is watching for you. You'll get a warning here, and as a notification, the moment your area is at risk.", color = LL.Text2)
                }
            } else {
                RiskCard(risk.level) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        LevelPill(risk.level, t("level_${risk.level.name}"))
                        Spacer(Modifier.weight(1f)); Text(pack.eventName, color = LL.Muted, fontSize = 13.sp)
                    }
                    ui.explain?.let { e ->
                        Text(e.title, style = MaterialTheme.typography.titleLarge.copy(fontSize = 24.sp))
                        Text(e.body, color = LL.Text2, fontSize = 16.sp, lineHeight = 23.sp)
                        SourceBadge(e.source)
                    }
                    if (risk.leaveBy != null && risk.minutesToLeave != null) {
                        val now = risk.minutesToLeave <= 0
                        val shape = RoundedCornerShape(LL.RadiusSm)
                        Column(Modifier.fillMaxWidth().clip(shape).background(if (now) DangerC else Color(0x47000000)).border(1.dp, if (now) Color.Transparent else LL.Line, shape).padding(vertical = 18.dp),
                            horizontalAlignment = Alignment.CenterHorizontally) {
                            if (now) Text(t("leave_now"), fontSize = 38.sp, fontWeight = FontWeight.ExtraBold, letterSpacing = (-1).sp)
                            else {
                                Eyebrow(t("leave_by"))
                                Text(AppViewModel.fmtTime(risk.leaveBy), fontSize = 56.sp, fontWeight = FontWeight.ExtraBold, letterSpacing = (-2).sp, style = Numeric)
                                Text(AppViewModel.fmtDur(risk.minutesToLeave), color = LL.Muted, style = Numeric)
                            }
                        }
                    }
                    risk.etaMin?.let { Text(if (it > 0) "${t("impact_in")} ${AppViewModel.fmtDur(it)}" else t("impact_now"), color = LL.Muted) }
                    risk.nearestShelter?.let { s ->
                        Inset {
                            Box(Modifier.size(48.dp).clip(RoundedCornerShape(14.dp)).background(LL.Good.copy(alpha = .12f)), contentAlignment = Alignment.Center) {
                                Text("↑", fontSize = 26.sp, fontWeight = FontWeight.Black, color = LL.GoodText, modifier = Modifier.rotate(s.bearingDeg.toFloat()))
                            }
                            Spacer(Modifier.width(14.dp))
                            Column(Modifier.weight(1f)) {
                                Eyebrow(t("nearest_shelter"))
                                Text(s.shelter.localizedName(ui.lang), fontWeight = FontWeight.SemiBold, fontSize = 16.sp)
                                Text("%.1f %s · ~%d %s".format(s.distanceKm, t("km"), risk.travelMin ?: 0, t("min")), color = LL.Text2, fontSize = 14.sp)
                            }
                            Box(Modifier.clip(CircleShape).background(LL.Panel3).clickable(role = Role.Button) {
                                ctx.startActivity(AIntent(AIntent.ACTION_VIEW, Uri.parse("google.navigation:q=${s.shelter.lat},${s.shelter.lng}&mode=w")))
                            }.padding(horizontal = 16.dp, vertical = 9.dp)) { Text("Go", fontWeight = FontWeight.SemiBold) }
                        }
                    }
                    if (risk.level != Level.SAFE) {
                        val opts = listOf(Intent.EVACUATING to "im_leaving", Intent.STAYING to "im_staying", Intent.AT_SHELTER to "at_shelter")
                        Segmented(opts.map { t(it.second) }, opts.indexOfFirst { it.first == ui.intent }) { vm.setIntent(opts[it].first) }
                    }
                }
                if (ui.steps.isNotEmpty()) LCard {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(t("guidance"), style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
                        DotChip(t("offline_badge"), LL.Text2, LL.Panel2)
                        SourceBadge(ui.stepsSource)
                    }
                    ui.steps.forEachIndexed { i, s ->
                        if (i > 0) HorizontalDivider(color = LL.Line)
                        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            Box(Modifier.size(30.dp).clip(RoundedCornerShape(10.dp)).background(LL.PrimarySoft), contentAlignment = Alignment.Center) {
                                Text("${i + 1}", color = Color(0xFF8B96FF), fontWeight = FontWeight.Bold, fontSize = 14.sp)
                            }
                            Column { Text(s.title, fontWeight = FontWeight.SemiBold); Text(s.text, color = LL.Text2, fontSize = 15.sp) }
                        }
                    }
                }
            }
            SecondaryButton("📞 " + t("call_emergency")) { ctx.startActivity(AIntent(AIntent.ACTION_DIAL, Uri.parse("tel:117"))) }
            Text(t("not_replacement"), fontSize = 12.sp, color = LL.Muted, textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth())
            Spacer(Modifier.height(8.dp))
        }
        SosDock(t("sos"), t("sos_title"), onSos)
    }
}

/** Hero card tinted by the warning level. */
@Composable
private fun RiskCard(level: Level, content: @Composable ColumnScope.() -> Unit) {
    val c by animateColorAsState(levelColor(level), label = "lv")
    LCard(border = c.copy(alpha = .38f), background = Brush.radialGradient(listOf(c.copy(alpha = .18f), LL.Panel), center = Offset.Zero, radius = 1100f), content = content)
}

// ------------------------------------------------------------------ SOS
@Composable
fun SosScreen(ui: UiState, vm: AppViewModel, onBack: () -> Unit) {
    val t = vm.t
    val ctx = LocalContext.current
    val sos = ui.sos
    Page {
        TopBar(t("sos_title"), onBack) {
            Box(Modifier.clip(CircleShape).background(DangerC).clickable(role = Role.Button) { ctx.startActivity(AIntent(AIntent.ACTION_DIAL, Uri.parse("tel:117"))) }
                .padding(horizontal = 16.dp, vertical = 8.dp)) { Text("📞 117", color = Color.White, fontWeight = FontWeight.Bold) }
        }
        when (sos.stage) {
            SosStage.INPUT -> {
                HoldToTalk(ui.lang, t("hold_to_talk")) { vm.sosText((sos.text + " " + it).trim()) }
                OutlinedTextField(sos.text, vm::sosText, Modifier.fillMaxWidth(), label = { Text(t("or_type")) }, minLines = 3, shape = RoundedCornerShape(LL.RadiusSm),
                    textStyle = LocalTextStyle.current.copy(fontSize = 18.sp), colors = fieldColors())
                val camera = rememberLauncherForActivityResult(ActivityResultContracts.TakePicturePreview()) { b: Bitmap? -> vm.sosPhoto(b?.let { scale(it) }) }
                SecondaryButton("📷 Photo" + if (sos.photo != null) " ✓" else "") { camera.launch(null) }
                PrimaryButton(if (sos.text.isBlank()) t("tap_form") else t("continue")) { vm.understand() }
            }
            SosStage.UNDERSTANDING -> LCard {
                Column(Modifier.fillMaxWidth().padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                    CircularProgressIndicator(color = LL.Primary, trackColor = LL.Panel3); Spacer(Modifier.height(16.dp)); Text(t("understanding"), fontSize = 17.sp)
                }
            }
            SosStage.CONFIRM -> {
                val f = sos.fields
                LCard {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(t("check_details"), style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f)); SourceBadge(sos.source, sos.latencyMs)
                    }
                    sos.photoNote?.let { Text(it, color = LL.Muted) }
                    Question(t("q_people")) { listOf(1, 2, 3, 4, 5, 6, 8, 10).forEach { n -> Chip("$n", f.people == n) { vm.sosField(f.copy(people = n)) } } }
                    Question(t("q_waterLevel")) { (0..4).forEach { w -> PicChip(WATER_ICON[w], t("water_$w"), f.waterLevel == w) { vm.sosField(f.copy(waterLevel = w)) } } }
                    Question(t("q_situation")) { SITUATIONS.forEach { s -> PicChip(SIT_ICON[s] ?: "", t("sit_$s"), f.situation == s) { vm.sosField(f.copy(situation = s)) } } }
                    Question(t("q_injured")) { (0..3).forEach { n -> Chip(if (n == 0) t("none") else "$n", f.injured == n) { vm.sosField(f.copy(injured = n)) } } }
                    Stepper(t("children"), f.children ?: 0, compact = true) { vm.sosField(f.copy(children = it)) }
                    Stepper(t("elderly"), f.elderly ?: 0, compact = true) { vm.sosField(f.copy(elderly = it)) }
                    Stepper(t("mobility"), f.mobilityImpaired ?: 0, compact = true) { vm.sosField(f.copy(mobilityImpaired = it)) }
                    OutlinedTextField(f.landmark ?: "", { vm.sosField(f.copy(landmark = it.take(60))) }, Modifier.fillMaxWidth(), label = { Text(t("q_landmark")) }, shape = RoundedCornerShape(LL.RadiusSm), colors = fieldColors())
                    if (f.missing.isNotEmpty()) Text("Still unknown: ${f.missing.joinToString()}", color = LL.Warn, fontSize = 14.sp)
                }
                PrimaryButton(t("send"), color = DangerC, enabled = ui.point != null) { vm.send() }
                if (ui.point == null) Text("Waiting for location…", color = LL.Warn)
            }
            SosStage.SENT -> {
                val number = vm.coordNumber()
                LCard {
                    Channel("${t("channel_data")}: " + if (sos.delivered) "✓ ${t("delivered")}" else t("queued"), sos.delivered)
                    Channel("${t("channel_sms")}: ${t("sms_ready")}", true) {
                        // User taps Send in their own SMS app — no SEND_SMS permission, no auto-send.
                        ctx.startActivity(AIntent(AIntent.ACTION_SENDTO, Uri.parse("smsto:$number")).putExtra("sms_body", sos.packet))
                    }
                    Channel(t("channel_copy"), true) { copy(ctx, sos.packet) }
                    Channel("Family: send readable message", true) { ctx.startActivity(AIntent(AIntent.ACTION_SENDTO, Uri.parse("smsto:")).putExtra("sms_body", vm.familyText())) }
                    if (sos.status in listOf("triaged", "assigned", "resolved")) Text("✓ ${t("help_aware")}", color = LL.GoodText, fontWeight = FontWeight.Bold, fontSize = 18.sp)
                    Text(sos.packet, fontFamily = FontFamily.Monospace, color = Color(0xFFA5F3FC), fontSize = 14.sp,
                        modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(LL.RadiusSm)).background(Color(0xFF03050A)).border(1.dp, LL.Line, RoundedCornerShape(LL.RadiusSm)).padding(14.dp))
                    Text("${sos.packet.length} / 160 ${t("packet_chars")}", color = LL.Muted, fontSize = 12.sp)
                }
                val tips = ui.pack?.guidance?.get(ui.lang)?.filter { "WAITING" in it.whenLevels }?.take(3).orEmpty()
                if (tips.isNotEmpty()) LCard { tips.forEach { c -> Column { Text(c.title, fontWeight = FontWeight.SemiBold); Text(c.text, color = LL.Text2) } } }
            }
        }
    }
}

@Composable
private fun fieldColors() = OutlinedTextFieldDefaults.colors(
    focusedBorderColor = LL.Primary, unfocusedBorderColor = LL.Line2, focusedContainerColor = LL.Panel, unfocusedContainerColor = LL.Panel, cursorColor = LL.Primary,
)

private fun scale(b: Bitmap): Bitmap { val k = minOf(1f, 768f / maxOf(b.width, b.height)); return Bitmap.createScaledBitmap(b, (b.width * k).toInt(), (b.height * k).toInt(), true) }
private fun copy(ctx: Context, s: String) = (ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(ClipData.newPlainText("Lifeline packet", s))

@Composable
private fun Channel(text: String, ok: Boolean, onClick: (() -> Unit)? = null) {
    Inset(color = LL.Panel2) {
        val c = if (ok) LL.Good else LL.Warn
        Box(Modifier.size(18.dp).clip(CircleShape).background(c.copy(alpha = .18f)), contentAlignment = Alignment.Center) { Box(Modifier.size(10.dp).clip(CircleShape).background(c)) }
        Spacer(Modifier.width(12.dp))
        Text(text, Modifier.weight(1f), fontSize = 15.sp)
        onClick?.let { Box(Modifier.clip(CircleShape).background(LL.Panel3).clickable(role = Role.Button, onClick = it).padding(horizontal = 14.dp, vertical = 7.dp)) { Text("Open", fontSize = 14.sp, fontWeight = FontWeight.SemiBold) } }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Question(label: String, content: @Composable () -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(label, fontWeight = FontWeight.SemiBold, fontSize = 16.sp)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) { content() }
    }
}

@Composable
private fun Chip(label: String, selected: Boolean, onClick: () -> Unit) {
    val bg by animateColorAsState(if (selected) LL.Primary else LL.Panel2, label = "chip")
    Box(Modifier.heightIn(min = 48.dp).widthIn(min = 52.dp).clip(CircleShape).background(bg).border(1.dp, if (selected) Color.Transparent else LL.Line, CircleShape)
        .clickable(role = Role.RadioButton, onClick = onClick).padding(horizontal = 16.dp), contentAlignment = Alignment.Center) {
        Text(label, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, color = if (selected) Color.White else LL.Text)
    }
}

@Composable
private fun PicChip(icon: String, label: String, selected: Boolean, onClick: () -> Unit) {
    val bg by animateColorAsState(if (selected) LL.Primary else LL.Panel2, label = "pchip")
    val shape = RoundedCornerShape(LL.RadiusSm)
    Column(Modifier.widthIn(min = 84.dp).clip(shape).background(bg).border(1.dp, if (selected) Color.Transparent else LL.Line, shape)
        .clickable(role = Role.RadioButton, onClick = onClick).padding(horizontal = 12.dp, vertical = 10.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Text(icon, fontSize = 24.sp)
        Text(label, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center, color = if (selected) Color.White else LL.Text)
    }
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
    val shape = RoundedCornerShape(LL.Radius)
    val bg by animateColorAsState(if (listening) DangerC else LL.Panel2, label = "talk")
    Box(Modifier.fillMaxWidth().height(132.dp).clip(shape).background(bg)
        .background(Brush.radialGradient(listOf(DangerC.copy(alpha = if (listening) 0f else .16f), Color.Transparent), center = Offset(500f, 0f), radius = 700f))
        .border(1.dp, DangerC.copy(alpha = if (listening) 0f else .45f), shape)
        .pointerInput(Unit) {
            detectTapGestures(onPress = {
                listening = true
                rec.startListening(AIntent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).putExtra(RecognizerIntent.EXTRA_LANGUAGE, locale).putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true))
                tryAwaitRelease()
                rec.stopListening()
            })
        }, contentAlignment = Alignment.Center) { Text("🎙️  $label", fontSize = 21.sp, fontWeight = FontWeight.Bold) }
}

// ------------------------------------------------------------------ Settings
@Composable
fun SettingsScreen(ui: UiState, vm: AppViewModel, requestSms: () -> Unit, onBack: () -> Unit) {
    val t = vm.t
    val ctx = LocalContext.current
    Page {
        TopBar(t("settings"), onBack)
        Eyebrow("Language")
        Segmented(LANG_NAMES.map { it.second }, LANG_NAMES.indexOfFirst { it.first == ui.lang }) { vm.setLang(LANG_NAMES[it].first) }
        Eyebrow("Preferences")
        RowGroup {
            DemoLocationPicker(ui, vm, inGroup = true)
            ListRow("🔋 " + t("battery_mode"), trailing = { Switch(ui.battery, vm::setBattery, colors = switchColors()) })
            ListRow("🛟 " + t("consent_title"), trailing = { Switch(ui.consent, vm::setConsent, colors = switchColors()) })
            ListRow("🏠 Household & onboarding", onClick = { vm.reopenOnboarding() })
        }
        Eyebrow("On-device AI")
        LCard(padding = PaddingValues(16.dp)) {
            ModelStatusRow(ui.model)
            if (ui.model !is ModelPrep.Available) SecondaryButton(t("prepare_btn")) { vm.prepareModel() }
            SecondaryButton("Run eval: on-device vs cloud (D1, 30 messages)") { vm.runEval() }
            ui.evalResult?.let { Text(it, fontFamily = FontFamily.Monospace, fontSize = 13.sp, color = LL.Text2) }
        }
        Eyebrow(t("gateway_mode"))
        RowGroup {
            ListRow(t("gateway_mode"), first = true, subtitle = "Demo only: forwards every received SMS to Firestore (sideloaded build, gateway account).",
                trailing = { Switch(ui.gatewayMode, { vm.setGateway(it); if (it) requestSms() }, colors = switchColors()) })
        }
        if (ui.gatewayMode) LCard(padding = PaddingValues(14.dp)) { Text(GatewayLog.read(ctx).ifEmpty { "No SMS received yet." }, fontFamily = FontFamily.Monospace, fontSize = 12.sp, color = LL.Text2) }
        Spacer(Modifier.height(24.dp))
    }
}

@Composable
private fun switchColors() = SwitchDefaults.colors(checkedTrackColor = LL.Primary, checkedThumbColor = Color.White, uncheckedTrackColor = LL.Panel3, uncheckedBorderColor = LL.Line2)
