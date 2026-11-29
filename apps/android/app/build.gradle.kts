// A Trusted Web Activity: the APK opens the deployed Spatia site full screen in Chrome, so web
// deploys update the app without a new APK. Android trusts it through /.well-known/assetlinks.json,
// which must list the SHA-256 of the key that signs this APK
plugins {
    id("com.android.application")
}

// Two sites, one per flavor: production (https://host, no port) and development (https://host:port,
// 8443 unless -PspatiaPort says otherwise). -PspatiaHost changes the host of both. The port is part
// of the origin Android verifies, and each flavor's manifest declares its own link filter, because
// production links omit the port and Android only matches a portless link to a portless filter
val host = providers.gradleProperty("spatiaHost").getOrElse("team32.dp-ext8.com")
val developmentPort = providers.gradleProperty("spatiaPort").getOrElse("8443")
require(developmentPort.toIntOrNull() in 1..65535 && developmentPort != "443") {
    "spatiaPort must be a port other than 443; build the production flavor for the portless site"
}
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
    }

    flavorDimensions += "site"
    productFlavors {
        create("development") {
            dimension = "site"
            manifestPlaceholders["port"] = developmentPort
            site("https://$host:$developmentPort")
        }
        create("production") {
            dimension = "site"
            site("https://$host")
        }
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

    buildFeatures {
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

// Points a flavor at a site origin (scheme, host and any port, no trailing slash)
fun com.android.build.api.dsl.ApplicationProductFlavor.site(origin: String) {
    // Literal text, not a @string reference: Android passes a referenced meta-data value as an int
    // ID, and LauncherActivity reads DEFAULT_URL with getString, so it would get null
    manifestPlaceholders["launchUrl"] = "$origin/"
    buildConfigField("String", "SITE_ORIGIN", "\"$origin\"")
    resValue(
        "string",
        "asset_statements",
        """[{\"relation\": [\"delegate_permission/common.handle_all_urls\"], \"target\": {\"namespace\": \"web\", \"site\": \"$origin\"}}]""",
    )
}

dependencies {
    implementation("com.google.androidbrowserhelper:androidbrowserhelper:2.8.0")
    testImplementation("junit:junit:4.13.2")
}
