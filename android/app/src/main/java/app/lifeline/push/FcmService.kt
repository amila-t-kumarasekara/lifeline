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
        val n = message.notification ?: return
        val level = message.data["level"] ?: ""
        // Foreground only (background notification payloads are shown by the system). Same id as the live
        // listener uses, so if both fire the user sees one notification.
        val id = if (message.data["type"] == "broadcast") LocationWorker.ID_BROADCAST else LocationWorker.ID_RISK
        LocationWorker.notifyLevel(this, "", n.title ?: "Lifeline", n.body ?: "", id)
    }
}
