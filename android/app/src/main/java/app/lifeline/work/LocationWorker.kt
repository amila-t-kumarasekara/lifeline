package app.lifeline.work

import android.Manifest
import android.annotation.SuppressLint
import android.app.PendingIntent
import android.content.Context
import android.content.pm.PackageManager
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters
import app.lifeline.LifelineApp
import app.lifeline.R
import app.lifeline.core.LatLng
import app.lifeline.core.Level
import app.lifeline.core.Risk
import app.lifeline.core.RiskConfig
import app.lifeline.data.Repo
import app.lifeline.ui.MainActivity
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import com.google.android.gms.tasks.CancellationTokenSource
import kotlinx.coroutines.tasks.await
import org.json.JSONObject

/**
 * Background risk check (WorkManager, 15-min floor). Plain code — no model in the background:
 * GPS vs cached zones → local notification when the level rises. Works with no network at all.
 */
class LocationWorker(ctx: Context, params: WorkerParameters) : CoroutineWorker(ctx, params) {
    override suspend fun doWork(): Result {
        val app = applicationContext as LifelineApp
        val prefs = app.prefs
        val packJson = prefs.packJson ?: return Result.success()
        val pack = runCatching { Repo.parsePack(JSONObject(packJson)) }.getOrNull() ?: return Result.success()
        val point = prefs.demoPoint ?: currentLocation(applicationContext) ?: prefs.lastPoint ?: return Result.success()
        prefs.lastPoint = point
        val risk = Risk.evaluate(point, prefs.household, pack.zones, pack.shelters, pack.clock.now(), RiskConfig())
        if (Risk.isEscalation(prefs.lastLevel, risk.level)) {
            val m = pack.messages[prefs.lang] ?: pack.messages["en"]
            notifyLevel(applicationContext, app.assetsRepo.t(prefs.lang, "level_${risk.level.name}"), m?.title ?: pack.eventName, m?.body ?: "")
        }
        prefs.lastLevel = risk.level
        if (risk.level != Level.SAFE) app.repo.shareLocation(pack.eventId, point, 50.0, risk.level, prefs.intent, pack.clock.now())
        return Result.success()
    }

    companion object {
        @SuppressLint("MissingPermission")
        suspend fun currentLocation(ctx: Context): LatLng? {
            if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED &&
                ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_COARSE_LOCATION) != PackageManager.PERMISSION_GRANTED) return null
            val client = LocationServices.getFusedLocationProviderClient(ctx)
            return runCatching {
                val loc = client.getCurrentLocation(Priority.PRIORITY_BALANCED_POWER_ACCURACY, CancellationTokenSource().token).await()
                    ?: client.lastLocation.await()
                loc?.let { LatLng(it.latitude, it.longitude) }
            }.getOrNull()
        }

        @SuppressLint("MissingPermission")
        /** One notification per kind (risk / broadcast), so FCM, the live listener and the local engine replace each other. */
        const val ID_RISK = 1001
        const val ID_BROADCAST = 1002

        fun notifyLevel(ctx: Context, level: String, title: String, body: String, id: Int = ID_RISK) {
            if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED &&
                android.os.Build.VERSION.SDK_INT >= 33) return
            val pi = PendingIntent.getActivity(ctx, 0, android.content.Intent(ctx, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
            val n = NotificationCompat.Builder(ctx, "risk_alerts")
                .setSmallIcon(R.drawable.ic_stat_lifeline)
                .setContentTitle(if (level.isEmpty()) title else "$level · $title").setContentText(body)
                .setStyle(NotificationCompat.BigTextStyle().bigText(body))
                .setPriority(NotificationCompat.PRIORITY_MAX).setCategory(NotificationCompat.CATEGORY_ALARM)
                .setContentIntent(pi).setAutoCancel(true).build()
            NotificationManagerCompat.from(ctx).notify(id, n)
        }
    }
}
