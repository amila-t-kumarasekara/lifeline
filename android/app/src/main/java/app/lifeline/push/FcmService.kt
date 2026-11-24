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
        LocationWorker.notifyLevel(this, level, n.title ?: "Lifeline", n.body ?: "")
    }
}
