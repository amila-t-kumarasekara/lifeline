package app.lifeline.gateway

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.provider.Telephony
import android.util.Log
import app.lifeline.LifelineApp
import com.google.firebase.Firebase
import com.google.firebase.auth.auth
import com.google.firebase.firestore.firestore

/**
 * Demo SMS gateway (hidden "Gateway mode", account with the `gateway` claim, sideloaded build).
 * Every inbound SMS is written to smsInbox; the onSmsReceived Cloud Function decodes LL1 packets
 * deterministically and sends free text to cloud extraction. Production alternative: telco webhook.
 */
class SmsReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Telephony.Sms.Intents.SMS_RECEIVED_ACTION) return
        val app = context.applicationContext as LifelineApp
        if (!app.prefs.gatewayMode || Firebase.auth.currentUser == null) return
        val msgs = Telephony.Sms.Intents.getMessagesFromIntent(intent) ?: return
        // Multipart SMS arrive as several PDUs from the same sender: join them.
        msgs.groupBy { it.originatingAddress ?: "unknown" }.forEach { (from, parts) ->
            val body = parts.joinToString("") { it.messageBody ?: "" }
            Firebase.firestore.collection("smsInbox").add(mapOf(
                "from" to from, "body" to body, "receivedAt" to System.currentTimeMillis(), "parsed" to false, "gateway" to Firebase.auth.currentUser?.uid,
            )).addOnFailureListener { Log.w("Gateway", "write failed (queued offline)", it) }
            app.prefs.let { GatewayLog.add(context, "$from: ${body.take(60)}") }
        }
    }
}

object GatewayLog {
    fun add(ctx: Context, line: String) {
        val sp = ctx.getSharedPreferences("gateway_log", Context.MODE_PRIVATE)
        val cur = sp.getString("log", "") ?: ""
        sp.edit().putString("log", (line + "\n" + cur).take(4000)).apply()
    }
    fun read(ctx: Context) = ctx.getSharedPreferences("gateway_log", Context.MODE_PRIVATE).getString("log", "") ?: ""
}
