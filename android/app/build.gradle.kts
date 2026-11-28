import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
}
// google-services.json is per-developer (gitignored). Without it the app runs against
// the emulator suite / placeholder options from gradle.properties.
if (file("google-services.json").exists()) apply(plugin = "com.google.gms.google-services")

val localProps = Properties()
rootProject.file("local.properties").takeIf { it.exists() }?.inputStream()?.use { localProps.load(it) }
fun lifelineString(name: String, default: String): String {
    val fromLocal = localProps.getProperty(name)?.trim()
    if (!fromLocal.isNullOrEmpty()) return fromLocal
    val fromGradle = findProperty(name)?.toString()?.trim()
    if (!fromGradle.isNullOrEmpty()) return fromGradle
    return default
}

android {
    namespace = "app.lifeline"
    compileSdk { version = release(37) { minorApiLevel = 1 } }

    defaultConfig {
        applicationId = "app.lifeline"
        minSdk = 26 // firebase-ai-ondevice requirement
        targetSdk = 36
        versionCode = 1
        versionName = "1.0-hackathon"
        buildConfigField("String", "PROJECT_ID", "\"${lifelineString("lifeline.projectId", "lifeline-hybrid")}\"")
        buildConfigField("boolean", "USE_EMULATORS", "${findProperty("lifeline.useEmulators") ?: false}")
        buildConfigField("String", "EMULATOR_HOST", "\"${lifelineString("lifeline.emulatorHost", "10.0.2.2")}\"")
        buildConfigField("boolean", "HAS_GOOGLE_SERVICES", "${file("google-services.json").exists()}")
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("debug") // hackathon sideload build
        }
    }
    buildFeatures { compose = true; buildConfig = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    // Single source of truth: the same prompts, schemas, guidance cards, UI strings and eval set as web + iOS.
    sourceSets["main"].assets.directories += listOf(
        "../../shared/i18n", "../../shared/guidance", "../../shared/prompts", "../../shared/schemas", "../../shared/eval",
    )
    // Shared cross-platform fixtures (packet vectors, risk fixtures) for unit tests.
    sourceSets["test"].resources.directories += listOf("../../shared/packet", "../../shared/risk")
    testOptions { unitTests.isReturnDefaultValues = true }
}

dependencies {
    implementation(platform("com.google.firebase:firebase-bom:35.2.0"))
    implementation("com.google.firebase:firebase-auth")
    implementation("com.google.firebase:firebase-firestore")
    implementation("com.google.firebase:firebase-messaging")
    implementation("com.google.firebase:firebase-config")
    implementation("com.google.firebase:firebase-functions")
    implementation("com.google.firebase:firebase-appcheck-playintegrity")
    implementation("com.google.firebase:firebase-appcheck-debug")
    // Firebase AI Logic + hybrid on-device inference (Gemini Nano via AICore)
    implementation("com.google.firebase:firebase-ai:18.2.0")
    implementation("com.google.firebase:firebase-ai-ondevice:16.0.0-beta08")

    implementation(platform("androidx.compose:compose-bom:2026.11.01"))
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.material:material-icons-extended")
    implementation("androidx.activity:activity-compose:1.13.0")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.11.1")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.11.1")
    implementation("androidx.work:work-runtime-ktx:2.12.0")
    implementation("com.google.android.gms:play-services-location:21.4.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-play-services:1.11.0")
    debugImplementation("androidx.compose.ui:ui-tooling")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20250517")
}
