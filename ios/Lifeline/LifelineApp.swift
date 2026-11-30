import SwiftUI
import FirebaseCore
import FirebaseAppCheck
import FirebaseAuth
import FirebaseFirestore
import FirebaseFunctions
import FirebaseMessaging
import FirebaseRemoteConfig
import UserNotifications

final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate, MessagingDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        // App Check (required): debug provider in dev, App Attest in release.
        #if DEBUG
        AppCheck.setAppCheckProviderFactory(AppCheckDebugProviderFactory())
        #else
        AppCheck.setAppCheckProviderFactory(LifelineAppCheckFactory())
        #endif

        if Bundle.main.path(forResource: "GoogleService-Info", ofType: "plist") != nil {
            FirebaseApp.configure()
        } else {
            // No plist: placeholder options for the local Emulator Suite.
            let o = FirebaseOptions(googleAppID: "1:000000000000:ios:0000000000000000", gcmSenderID: "000000000000")
            o.projectID = "lifeline-hybrid"; o.apiKey = "AIzaSyDemoKeyForLocalEmulatorOnly000000"
            FirebaseApp.configure(options: o)
        }
        // Debug builds use the local Emulator Suite even when GoogleService-Info.plist is present (the plist then only
        // supplies real FCM/APNs identity); set USE_EMULATORS=0 in the scheme to hit the real backend from a debug build.
        let env = ProcessInfo.processInfo.environment["USE_EMULATORS"]
        let hasPlist = Bundle.main.path(forResource: "GoogleService-Info", ofType: "plist") != nil
        #if DEBUG
        let useEmulators = env != "0"
        #else
        let useEmulators = env == "1" || !hasPlist
        #endif
        if useEmulators {
            // The simulator shares the Mac's network, so localhost always works (a LAN IP goes stale when Wi-Fi changes).
            // A physical device needs the Mac's LAN IP from Info.plist (LIFELINE_EMULATOR_HOST).
            #if targetEnvironment(simulator)
            let host = "127.0.0.1"
            #else
            let host = (Bundle.main.object(forInfoDictionaryKey: "LIFELINE_EMULATOR_HOST") as? String)?
                .trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty ?? "127.0.0.1"
            #endif
            Auth.auth().useEmulator(withHost: host, port: 9099)
            let s = Firestore.firestore().settings
            s.host = "\(host):8080"; s.isSSLEnabled = false
            Firestore.firestore().settings = s
            Functions.functions(region: "asia-south1").useEmulator(withHost: host, port: 5001)
        }
        // Offline persistence: SOS writes are queued on disk and flush on any data signal.
        let settings = Firestore.firestore().settings
        settings.cacheSettings = PersistentCacheSettings(sizeBytes: NSNumber(value: 50 * 1024 * 1024))
        Firestore.firestore().settings = settings

        let rc = RemoteConfig.remoteConfig()
        let rcs = RemoteConfigSettings(); rcs.minimumFetchInterval = 600
        rc.configSettings = rcs
        rc.setDefaults(Self.remoteConfigDefaults())
        rc.fetchAndActivate()

        UNUserNotificationCenter.current().delegate = self
        Messaging.messaging().delegate = self
        application.registerForRemoteNotifications()
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        Messaging.messaging().apnsToken = deviceToken
    }

    /// Foreground: the live alerts listener already raised a local notification for this warning, so don't show the
    /// pushed copy a second time. Local notifications (listener / offline risk engine) are shown as banners.
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        notification.request.trigger is UNPushNotificationTrigger ? [] : [.banner, .sound]
    }

    /// FCM token issued or rotated: register it for push warnings.
    func messaging(_ messaging: Messaging, didReceiveRegistrationToken fcmToken: String?) {
        guard let token = fcmToken, let uid = Auth.auth().currentUser?.uid else { return }
        Firestore.firestore().collection("users").document(uid).setData(["fcmTokens": FieldValue.arrayUnion([token])], merge: true)
    }

    static func remoteConfigDefaults() -> [String: NSObject] {
        let a = SharedAssets()
        var d: [String: NSObject] = [
            "cloud_model": "gemini-3.5-flash-lite" as NSString, "ondevice_langs": "[\"en\"]" as NSString,
            "risk_buffer_min_default": 60 as NSNumber, "risk_buffer_min_vulnerable": 120 as NSNumber,
            "coord_sms_number": "+94770000000" as NSString, "feature_photo": true as NSNumber, "feature_family_sms": true as NSNumber,
            "mode_d2_ios": "PREFER_IN_CLOUD" as NSString,
        ]
        for (k, v) in a.prompts where k != "version" { if let s = v as? String { d["prompt_\(k)"] = s as NSString } }
        for t in ["d1", "d3", "d4", "d5"] { d["mode_\(t)"] = "PREFER_ON_DEVICE" as NSString }
        return d
    }
}

final class LifelineAppCheckFactory: NSObject, AppCheckProviderFactory {
    func createProvider(with app: FirebaseApp) -> (any AppCheckProvider)? { AppAttestProvider(app: app) }
}

@main
struct LifelineApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) var delegate
    @StateObject private var store = Store()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(store)
                .environmentObject(SosModel(store: store))
                .preferredColorScheme(.dark) // high contrast, dark during events (battery + night)
                .onAppear { store.start() }
        }
    }
}
