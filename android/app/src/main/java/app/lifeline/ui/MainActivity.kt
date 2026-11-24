package app.lifeline.ui

import android.Manifest
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.lifecycle.compose.collectAsStateWithLifecycle

class MainActivity : ComponentActivity() {
    private val vm: AppViewModel by viewModels()

    private val perms = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { vm.startLocationUpdates() }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        perms.launch(buildList {
            add(Manifest.permission.ACCESS_FINE_LOCATION); add(Manifest.permission.ACCESS_COARSE_LOCATION)
            add(Manifest.permission.RECORD_AUDIO)
            if (Build.VERSION.SDK_INT >= 33) add(Manifest.permission.POST_NOTIFICATIONS)
        }.toTypedArray())
        setContent { LifelineTheme { Surface(Modifier.fillMaxSize()) { Root(vm) { perms.launch(arrayOf(Manifest.permission.RECEIVE_SMS)) } } } }
    }
}

@Composable
fun Root(vm: AppViewModel, requestSms: () -> Unit) {
    val ui by vm.ui.collectAsStateWithLifecycle()
    var screen by rememberSaveable { mutableStateOf("home") }
    when {
        !ui.onboarded -> OnboardingScreen(ui, vm)
        screen == "sos" -> SosScreen(ui, vm) { vm.sosReset(); screen = "home" }
        screen == "settings" -> SettingsScreen(ui, vm, requestSms) { screen = "home" }
        else -> HomeScreen(ui, vm, onSos = { screen = "sos" }, onSettings = { screen = "settings" })
    }
}

// High contrast, dark by default during events (battery + night).
val SafeC = Color(0xFF16A34A); val WatchC = Color(0xFFEAB308); val WarningC = Color(0xFFF97316); val DangerC = Color(0xFFDC2626)

@Composable
fun LifelineTheme(content: @Composable () -> Unit) {
    val dark = isSystemInDarkTheme() || true
    val scheme = if (dark) darkColorScheme(primary = Color(0xFF3B82F6), error = DangerC, background = Color(0xFF0B1220), surface = Color(0xFF0B1220), surfaceVariant = Color(0xFF18233B))
    else lightColorScheme(primary = Color(0xFF2563EB), error = DangerC)
    val remembered = remember { scheme }
    MaterialTheme(colorScheme = remembered, content = content)
}
