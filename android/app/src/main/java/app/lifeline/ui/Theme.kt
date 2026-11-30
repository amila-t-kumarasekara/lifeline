package app.lifeline.ui

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.*
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.scale
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.lifeline.core.Level

/**
 * Lifeline design tokens. Same values as web (styles.css) and iOS (Theme.swift):
 * dark ink surfaces, hairline borders, indigo brand accent; red is reserved for DANGER and SOS.
 */
object LL {
    val Bg = Color(0xFF07090F)
    val Panel = Color(0xFF10141D)
    val Panel2 = Color(0xFF161B26)
    val Panel3 = Color(0xFF1D2330)
    val Line = Color(0x12FFFFFF)
    val Line2 = Color(0x1FFFFFFF)
    val Text = Color(0xFFF1F4FA)
    val Text2 = Color(0xFFC3CAD8)
    val Muted = Color(0xFF8790A3)
    val Primary = Color(0xFF6E7BFF)
    val PrimarySoft = Color(0x246E7BFF)
    val Violet = Color(0xFFA855F7)
    val Good = Color(0xFF22C55E)
    val GoodText = Color(0xFF4ADE80)
    val Warn = Color(0xFFF59E0B)
    val Radius = 20.dp
    val RadiusSm = 14.dp
}

val SafeC = Color(0xFF22C55E); val WatchC = Color(0xFFEAB308); val WarningC = Color(0xFFF97316); val DangerC = Color(0xFFEF4444)

fun levelColor(l: Level) = when (l) { Level.SAFE -> SafeC; Level.WATCH -> WatchC; Level.WARNING -> WarningC; Level.DANGER -> DangerC }
/** Text colour on a level-coloured fill (dark on yellow/orange for contrast). */
fun levelInk(l: Level) = when (l) { Level.WATCH -> Color(0xFF1A1402); Level.WARNING -> Color(0xFF1C0D02); Level.SAFE -> Color(0xFF04130A); Level.DANGER -> Color.White }

private val LifelineTypography = Typography().let { t ->
    t.copy(
        headlineLarge = t.headlineLarge.copy(fontWeight = FontWeight.ExtraBold, letterSpacing = (-0.8).sp),
        headlineMedium = t.headlineMedium.copy(fontWeight = FontWeight.Bold, letterSpacing = (-0.6).sp),
        titleLarge = t.titleLarge.copy(fontWeight = FontWeight.Bold, letterSpacing = (-0.4).sp),
        titleMedium = t.titleMedium.copy(fontWeight = FontWeight.SemiBold, letterSpacing = (-0.2).sp),
        bodyLarge = t.bodyLarge.copy(lineHeight = 24.sp),
        labelSmall = t.labelSmall.copy(fontWeight = FontWeight.SemiBold, letterSpacing = 0.8.sp),
    )
}

@Composable
fun LifelineTheme(content: @Composable () -> Unit) {
    // High contrast and dark during events (battery + night), regardless of system theme.
    val scheme = darkColorScheme(
        primary = LL.Primary, onPrimary = Color.White, primaryContainer = LL.PrimarySoft, onPrimaryContainer = LL.Text,
        secondary = LL.Violet, error = DangerC,
        background = LL.Bg, onBackground = LL.Text, surface = LL.Bg, onSurface = LL.Text,
        surfaceVariant = LL.Panel2, onSurfaceVariant = LL.Text2, surfaceContainer = LL.Panel, surfaceContainerHigh = LL.Panel2,
        outline = LL.Line2, outlineVariant = LL.Line,
    )
    MaterialTheme(colorScheme = scheme, typography = LifelineTypography, shapes = Shapes(
        small = RoundedCornerShape(10.dp), medium = RoundedCornerShape(LL.RadiusSm), large = RoundedCornerShape(LL.Radius),
    ), content = content)
}

// ------------------------------------------------------------------ building blocks

/** Surface card: panel fill, hairline border, 20 dp corners. */
@Composable
fun LCard(modifier: Modifier = Modifier, border: Color = LL.Line, background: Brush? = null, padding: PaddingValues = PaddingValues(20.dp), content: @Composable ColumnScope.() -> Unit) {
    val shape = RoundedCornerShape(LL.Radius)
    Column(
        modifier.fillMaxWidth().clip(shape)
            .then(if (background != null) Modifier.background(background) else Modifier.background(LL.Panel))
            .border(1.dp, border, shape).padding(padding),
        verticalArrangement = Arrangement.spacedBy(12.dp), content = content,
    )
}

/** Inset row inside a card (shelter, countdown, channels). */
@Composable
fun Inset(modifier: Modifier = Modifier, color: Color = Color(0x47000000), content: @Composable RowScope.() -> Unit) {
    val shape = RoundedCornerShape(LL.RadiusSm)
    Row(modifier.fillMaxWidth().clip(shape).background(color).border(1.dp, LL.Line, shape).padding(14.dp), verticalAlignment = Alignment.CenterVertically, content = content)
}

@Composable
fun BrandMark(size: Int = 32) {
    Box(Modifier.size(size.dp).clip(RoundedCornerShape((size * 0.31).dp)).background(Brush.linearGradient(listOf(LL.Primary, LL.Violet))), contentAlignment = Alignment.Center) {
        // pulse line
        Box(Modifier.size((size * 0.56).dp).drawBehind {
            val w = this.size.width; val h = this.size.height
            val p = androidx.compose.ui.graphics.Path().apply {
                moveTo(0f, h * .5f); lineTo(w * .2f, h * .5f); lineTo(w * .32f, h * .2f); lineTo(w * .52f, h * .8f); lineTo(w * .64f, h * .5f); lineTo(w, h * .5f)
            }
            drawPath(p, Color.White, style = Stroke(width = w * .11f, cap = androidx.compose.ui.graphics.StrokeCap.Round, join = androidx.compose.ui.graphics.StrokeJoin.Round))
        })
    }
}

@Composable
fun Brand() {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        BrandMark(); Text("Lifeline", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.ExtraBold)
    }
}

/** Small status chip with a dot (online/offline, source badges). */
@Composable
fun DotChip(text: String, fg: Color, bg: Color = fg.copy(alpha = .13f)) {
    Row(Modifier.clip(CircleShape).background(bg).padding(horizontal = 10.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        Box(Modifier.size(7.dp).clip(CircleShape).background(fg))
        Text(text, color = fg, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
    }
}

@Composable
fun LevelPill(level: Level, label: String, small: Boolean = false) {
    val blink by rememberInfiniteTransition(label = "blink").animateFloat(1f, .25f, infiniteRepeatable(tween(600), RepeatMode.Reverse), label = "a")
    Row(Modifier.clip(CircleShape).background(levelColor(level)).padding(horizontal = if (small) 10.dp else 14.dp, vertical = if (small) 4.dp else 7.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(label.uppercase(), color = levelInk(level), fontWeight = FontWeight.ExtraBold, fontSize = if (small) 12.sp else 16.sp, letterSpacing = 1.sp)
        if (level == Level.DANGER) Box(Modifier.size(8.dp).graphicsLayer { alpha = blink }.clip(CircleShape).background(Color.White))
    }
}

@Composable
fun Eyebrow(text: String, color: Color = LL.Muted) = Text(text.uppercase(), color = color, style = MaterialTheme.typography.labelSmall)

@Composable
fun PrimaryButton(text: String, modifier: Modifier = Modifier, color: Color = LL.Primary, enabled: Boolean = true, onClick: () -> Unit) {
    Button(onClick, modifier.fillMaxWidth().heightIn(min = 58.dp), enabled = enabled, shape = RoundedCornerShape(LL.RadiusSm),
        colors = ButtonDefaults.buttonColors(containerColor = color, contentColor = Color.White, disabledContainerColor = color.copy(alpha = .35f)),
        elevation = ButtonDefaults.buttonElevation(defaultElevation = 0.dp)) {
        Text(text, fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
    }
}

@Composable
fun SecondaryButton(text: String, modifier: Modifier = Modifier, onClick: () -> Unit) {
    OutlinedButton(onClick, modifier.fillMaxWidth().heightIn(min = 54.dp), shape = RoundedCornerShape(LL.RadiusSm),
        border = BorderStroke(1.dp, LL.Line2), colors = ButtonDefaults.outlinedButtonColors(containerColor = LL.Panel2, contentColor = LL.Text)) {
        Text(text, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
    }
}

/** Radio-style choice row (language, consent). */
@Composable
fun ChoiceRow(text: String, selected: Boolean, onClick: () -> Unit) {
    val shape = RoundedCornerShape(LL.RadiusSm)
    val border by animateColorAsState(if (selected) LL.Primary else LL.Line, label = "b")
    Row(Modifier.fillMaxWidth().heightIn(min = 60.dp).clip(shape).background(if (selected) LL.PrimarySoft else LL.Panel).border(1.dp, border, shape)
        .clickable(role = Role.RadioButton, onClick = onClick).padding(horizontal = 18.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(text, Modifier.weight(1f), fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
        Box(Modifier.size(22.dp).clip(CircleShape).border(2.dp, if (selected) LL.Primary else LL.Line2, CircleShape), contentAlignment = Alignment.Center) {
            if (selected) Box(Modifier.size(12.dp).clip(CircleShape).background(LL.Primary))
        }
    }
}

/** iOS-style segmented control (intent: leaving / staying / at shelter). */
@Composable
fun Segmented(options: List<String>, selected: Int, onSelect: (Int) -> Unit) {
    val shape = RoundedCornerShape(16.dp)
    Row(Modifier.fillMaxWidth().clip(shape).background(Color(0x4D000000)).border(1.dp, LL.Line, shape).padding(4.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        options.forEachIndexed { i, label ->
            val on = i == selected
            val bg by animateColorAsState(if (on) LL.Panel3 else Color.Transparent, label = "seg")
            Box(Modifier.weight(1f).heightIn(min = 48.dp).clip(RoundedCornerShape(12.dp)).background(bg).clickable(role = Role.Tab) { onSelect(i) }.padding(4.dp), contentAlignment = Alignment.Center) {
                Text(label, color = if (on) LL.Text else LL.Text2, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center)
            }
        }
    }
}

/** Grouped list rows (settings). */
@Composable
fun RowGroup(content: @Composable ColumnScope.() -> Unit) {
    val shape = RoundedCornerShape(LL.Radius)
    Column(Modifier.fillMaxWidth().clip(shape).background(LL.Panel).border(1.dp, LL.Line, shape), content = content)
}

@Composable
fun ListRow(title: String, first: Boolean = false, subtitle: String? = null, onClick: (() -> Unit)? = null, trailing: @Composable (() -> Unit)? = { if (onClick != null) Text("›", color = LL.Muted, fontSize = 22.sp) }) {
    if (!first) HorizontalDivider(color = LL.Line)
    Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier).padding(horizontal = 16.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(title, fontSize = 16.sp, fontWeight = FontWeight.Medium)
            subtitle?.let { Text(it, fontSize = 13.sp, color = LL.Muted) }
        }
        trailing?.invoke()
    }
}

/** Stepper row: label + − value + . */
@Composable
fun Stepper(label: String, value: Int, min: Int = 0, compact: Boolean = false, onChange: (Int) -> Unit) {
    val shape = RoundedCornerShape(LL.RadiusSm)
    val btn = if (compact) 38.dp else 46.dp
    Row(Modifier.fillMaxWidth().clip(shape).background(LL.Panel).border(1.dp, LL.Line, shape).padding(horizontal = 16.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(label, Modifier.weight(1f), fontSize = if (compact) 15.sp else 17.sp)
        StepBtn("−", "fewer $label", btn) { onChange(maxOf(min, value - 1)) }
        Text("$value", Modifier.width(44.dp), fontSize = 20.sp, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center)
        StepBtn("+", "more $label", btn) { onChange(value + 1) }
    }
}

@Composable
private fun StepBtn(symbol: String, desc: String, size: androidx.compose.ui.unit.Dp, onClick: () -> Unit) {
    Box(Modifier.size(size).clip(RoundedCornerShape(12.dp)).background(LL.Panel2).border(1.dp, LL.Line, RoundedCornerShape(12.dp))
        .clickable(role = Role.Button, onClickLabel = desc, onClick = onClick), contentAlignment = Alignment.Center) {
        Text(symbol, fontSize = 22.sp, fontWeight = FontWeight.Medium)
    }
}

/** SOS button with a breathing halo ring. */
@Composable
fun SosButton(label: String, desc: String, modifier: Modifier = Modifier, onClick: () -> Unit) {
    val t = rememberInfiniteTransition(label = "halo")
    val p by t.animateFloat(0f, 1f, infiniteRepeatable(tween(2200, easing = FastOutSlowInEasing)), label = "p")
    Box(modifier.size(110.dp), contentAlignment = Alignment.Center) {
        Box(Modifier.size(84.dp).scale(1f + p * .45f).graphicsLayer { alpha = (1f - p) * .9f }.border(2.dp, DangerC.copy(alpha = .7f), CircleShape))
        Box(Modifier.size(84.dp).clip(CircleShape)
            .background(Brush.radialGradient(listOf(Color(0xFFFF6B6B), Color(0xFFDC2626)), center = Offset(90f, 70f), radius = 220f))
            .clickable(role = Role.Button, onClickLabel = desc, onClick = onClick)
            .semantics { contentDescription = desc }, contentAlignment = Alignment.Center) {
            Text(label, color = Color.White, fontSize = 22.sp, fontWeight = FontWeight.Black, letterSpacing = 1.sp)
        }
    }
}

/**
 * Bottom dock holding the SOS button. It sits *below* the scrolling page (not floating over it), so the
 * button never covers "Leave now", the shelter card or any other content, and SOS is always reachable.
 */
@Composable
fun SosDock(label: String, desc: String, onClick: () -> Unit) {
    Column(Modifier.fillMaxWidth().background(LL.Bg)) {
        HorizontalDivider(color = LL.Line)
        Row(Modifier.fillMaxWidth().navigationBarsPadding().padding(start = 20.dp, end = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(desc, fontWeight = FontWeight.SemiBold, fontSize = 17.sp, color = LL.Text,
                modifier = Modifier.weight(1f).clickable(role = Role.Button, onClick = onClick).padding(vertical = 12.dp))
            SosButton(label, desc, onClick = onClick)
        }
    }
}

/** Soft level-tinted glow behind a screen (top of page). */
fun Modifier.levelGlow(c: Color): Modifier = drawBehind {
    drawRect(Brush.radialGradient(listOf(c.copy(alpha = .26f), Color.Transparent), center = Offset(size.width / 2, -size.width * .15f), radius = size.width * 1.1f))
}

val Numeric = TextStyle(fontFeatureSettings = "tnum")
