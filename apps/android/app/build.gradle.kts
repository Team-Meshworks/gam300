// A Trusted Web Activity: the APK opens the deployed Spatia site full screen in Chrome, so web
// deploys update the app without a new APK. Android trusts it through /.well-known/assetlinks.json,
// which must list the SHA-256 of the key that signs this APK
plugins {
    id("com.android.application")
}

// The development site by default; -PspatiaHost/-PspatiaPort build for another HTTPS origin
// (production is -PspatiaPort=443). The port is part of the origin Android verifies
val host = providers.gradleProperty("spatiaHost").getOrElse("team32.dp-ext8.com")
val port = providers.gradleProperty("spatiaPort").getOrElse("8443")
val origin = if (port == "443") "https://$host" else "https://$host:$port"
// CI supplies the release key; without it the APK is debug-signed and opens with a URL bar
val keystore = providers.environmentVariable("SPATIA_KEYSTORE").orNull

android {
    namespace = "com.teammeshworks.spatia"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.teammeshworks.spatia"
        minSdk = 24
        targetSdk = 36
        versionCode = providers.environmentVariable("GITHUB_RUN_NUMBER").orNull?.toInt() ?: 1
        versionName = "1.0." + (providers.environmentVariable("GITHUB_RUN_NUMBER").orNull ?: "0")
        manifestPlaceholders["host"] = host
        manifestPlaceholders["port"] = port
        // Literal text, not a @string reference: Android passes a referenced meta-data value as
        // an int ID, and LauncherActivity reads DEFAULT_URL with getString, so it would get null
        manifestPlaceholders["launchUrl"] = "$origin/"
        resValue(
            "string",
            "asset_statements",
            """[{\"relation\": [\"delegate_permission/common.handle_all_urls\"], \"target\": {\"namespace\": \"web\", \"site\": \"$origin\"}}]""",
        )
    }

    signingConfigs {
        if (keystore != null) {
            create("release") {
                storeFile = file(keystore)
                storePassword = providers.environmentVariable("SPATIA_KEYSTORE_PASSWORD").get()
                keyAlias = providers.environmentVariable("SPATIA_KEY_ALIAS").get()
                keyPassword = providers.environmentVariable("SPATIA_KEY_PASSWORD").get()
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.findByName("release") ?: signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation("com.google.androidbrowserhelper:androidbrowserhelper:2.8.0")
}
