import java.util.Properties

plugins { id("com.android.application") version "9.4.1" }

// Never in the repository: see README.md.
val signing = Properties().apply {
    val path = System.getenv("VINYLSYNC_SIGNING") ?: "signing.properties"
    file(path).takeIf { it.exists() }?.inputStream()?.use { load(it) }
}

android {
    namespace = "io.github.miausalvaje.vinylsync"
    compileSdk = 36
    defaultConfig {
        applicationId = "io.github.miausalvaje.vinylsync"
        minSdk = 28
        targetSdk = 36
        versionCode = 1
        versionName = "1.0.0"
        // Prefills the server on first start: ./gradlew assembleRelease -PdefaultServer=https://...
        manifestPlaceholders["defaultServer"] = providers.gradleProperty("defaultServer").getOrElse("")
    }
    signingConfigs {
        if (signing.isNotEmpty()) create("release") {
            storeFile = file(signing.getProperty("storeFile"))
            storePassword = signing.getProperty("storePassword")
            keyAlias = signing.getProperty("keyAlias")
            keyPassword = signing.getProperty("keyPassword")
        }
    }
    buildTypes {
        debug { applicationIdSuffix = ".debug" }
        release { signingConfig = signingConfigs.findByName("release") }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    lint { warningsAsErrors = false; abortOnError = true }
}

dependencies {
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20250517")
}
