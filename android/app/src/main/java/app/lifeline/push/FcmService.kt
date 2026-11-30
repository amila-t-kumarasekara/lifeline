package app.lifeline.push

import app.lifeline.LifelineApp
import app.lifeline.work.LocationWorker
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

class FcmService : FirebaseMessagingService() {
    override fun onNewToken(token: String) {
        (application as LifelineApp).repo.addFcmToken(token)
    }

    override fun onMessageReceived(message: RemoteMessage) {
        // Data-only messages reach here in foreground AND background. Same id and title format as the live
        // listener (AppViewModel.onAlerts), so if both fire the second replaces the first: one notification.
        val d = message.data
        val title = d["title"] ?: message.notification?.title ?: return
        val body = d["body"] ?: message.notification?.body ?: ""
        val broadcast = d["type"] == "broadcast"
        val level = if (broadcast) (d["level"] ?: "") else "" // risk titles already start with the level
        LocationWorker.notifyLevel(this, level, title, body, if (broadcast) LocationWorker.ID_BROADCAST else LocationWorker.ID_RISK)
    }
}
