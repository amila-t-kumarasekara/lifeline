package app.lifeline

import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import app.lifeline.ai.HybridAi
import app.lifeline.data.Assets
import app.lifeline.data.Prefs
import app.lifeline.data.Repo
import app.lifeline.work.LocationWorker
import com.google.firebase.Firebase
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import com.google.firebase.appcheck.FirebaseAppCheck
import com.google.firebase.appcheck.debug.DebugAppCheckProviderFactory
import com.google.firebase.appcheck.playintegrity.PlayIntegrityAppCheckProviderFactory
import com.google.firebase.auth.auth
import com.google.firebase.firestore.firestore
import com.google.firebase.firestore.firestoreSettings
import com.google.firebase.firestore.persistentCacheSettings
import com.google.firebase.functions.functions
import com.google.firebase.remoteconfig.remoteConfig
import com.google.firebase.remoteconfig.remoteConfigSettings
import java.util.concurrent.TimeUnit

class LifelineApp : Application() {
    lateinit var assetsRepo: Assets; private set
    lateinit var prefs: Prefs; private set
    lateinit var repo: Repo; private set
    lateinit var ai: HybridAi; private set

    override fun onCreate() {
        super.onCreate()
        instance = this
        if (FirebaseApp.getApps(this).isEmpty()) {
            // No google-services.json: placeholder options for the emulator suite.
            FirebaseApp.initializeApp(this, FirebaseOptions.Builder()
                .setProjectId(BuildConfig.PROJECT_ID).setApplicationId("1:000000000000:android:0000000000000000")
                .setApiKey("AIzaSyDemoKeyForLocalEmulatorOnly000000").build())
        }
        // App Check: Play Integrity for release, debug provider for dev builds. Firebase AI Logic (cloud fallback)
        // has no emulator and requires it, so install it whenever a real project is configured. Register the debug
        // token printed in logcat in the Firebase console (App Check → Manage debug tokens): an unregistered token
        // makes every exchange fail only after ~80 s. Skipped for the placeholder emulator-only config.
        if (!BuildConfig.USE_EMULATORS || BuildConfig.HAS_GOOGLE_SERVICES) {
            FirebaseAppCheck.getInstance().installAppCheckProviderFactory(
                if (BuildConfig.DEBUG) DebugAppCheckProviderFactory.getInstance() else PlayIntegrityAppCheckProviderFactory.getInstance(),
            )
        }
        if (BuildConfig.USE_EMULATORS) {
            val host = BuildConfig.EMULATOR_HOST
            Firebase.auth.useEmulator(host, 9099)
            Firebase.firestore.useEmulator(host, 8080)
            Firebase.functions("asia-south1").useEmulator(host, 5001)
        }
        // Offline persistence: SOS writes are queued on disk and flush on any data signal.
        Firebase.firestore.firestoreSettings = firestoreSettings {
            setLocalCacheSettings(persistentCacheSettings { setSizeBytes(50L * 1024 * 1024) })
        }

        assetsRepo = Assets(this)
        prefs = Prefs(this)
        Firebase.remoteConfig.setConfigSettingsAsync(remoteConfigSettings { minimumFetchIntervalInSeconds = if (BuildConfig.DEBUG) 30 else 600 })
        Firebase.remoteConfig.setDefaultsAsync(remoteConfigDefaults())
        Firebase.remoteConfig.fetchAndActivate()
        ai = HybridAi(this, assetsRepo)
        repo = Repo(this, prefs)

        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel("risk_alerts", "Risk alerts", NotificationManager.IMPORTANCE_HIGH).apply { description = "Warning level changes and leave-by reminders" })
        nm.createNotificationChannel(NotificationChannel("sos_status", "SOS status", NotificationManager.IMPORTANCE_DEFAULT))
        nm.createNotificationChannel(NotificationChannel("gateway", "SMS gateway", NotificationManager.IMPORTANCE_LOW))

        // Background risk checks are plain code (no AI in background — foreground-only per platform docs).
        WorkManager.getInstance(this).enqueueUniquePeriodicWork(
            "risk-check", ExistingPeriodicWorkPolicy.KEEP, PeriodicWorkRequestBuilder<LocationWorker>(15, TimeUnit.MINUTES).build(),
        )
    }

    private fun remoteConfigDefaults(): Map<String, Any> {
        val p = assetsRepo.prompts
        val m = mutableMapOf<String, Any>(
            "cloud_model" to "gemini-3.5-flash-lite",
            "prompt_version" to p.optInt("version"),
            "schemas" to assetsRepo.schemas.toString(),
            "ondevice_langs" to "[\"en\"]",
            "risk_buffer_min_default" to 60, "risk_buffer_min_vulnerable" to 120,
            "location_upload_interval_min" to 5,
            "coord_sms_number" to "+94770000000",
            "feature_photo" to true, "feature_family_sms" to true,
        )
        p.keys().forEach { k -> if (k != "version") m["prompt_$k"] = p.getString(k) }
        listOf("d1", "d2", "d3", "d4", "d5").forEach { m["mode_$it"] = "PREFER_ON_DEVICE" }
        return m
    }

    companion object { lateinit var instance: LifelineApp; private set }
}
