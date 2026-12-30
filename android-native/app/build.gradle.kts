plugins {
    id("com.android.application")
}

android {
    namespace = "com.serieradar.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.serieradar.app"
        minSdk = 24
        targetSdk = 35
        versionCode = 93
        versionName = "1.29.0"
    }

    signingConfigs {
        create("release") {
            fun envOrProp(env: String, prop: String): String? {
                val v = System.getenv(env) ?: (project.findProperty(prop) as String?)
                return v?.takeIf { it.isNotBlank() }
            }
            val ksFile = envOrProp("SERIES_RADAR_KEYSTORE", "seriesRadar.keystore")
            val ksPassword = envOrProp("SERIES_RADAR_KEYSTORE_PASSWORD", "seriesRadar.keystorePassword")
            val alias = envOrProp("SERIES_RADAR_KEY_ALIAS", "seriesRadar.keyAlias")
            val keyPass = envOrProp("SERIES_RADAR_KEY_PASSWORD", "seriesRadar.keyPassword")
            if (ksFile != null && ksPassword != null && alias != null && keyPass != null) {
                storeFile = file(ksFile)
                storePassword = ksPassword
                keyAlias = alias
                keyPassword = keyPass
            } else {
                // Fail closed for release builds: a debug-key release would be a
                // forgeable update. Debug builds still use the local keystore.
                val wantsRelease = gradle.startParameter.taskNames.any {
                    it.contains("Release", ignoreCase = true)
                }
                if (wantsRelease) {
                    throw GradleException(
                        "Release signing secrets are required (SERIES_RADAR_KEYSTORE, " +
                            "SERIES_RADAR_KEYSTORE_PASSWORD, SERIES_RADAR_KEY_ALIAS, SERIES_RADAR_KEY_PASSWORD)."
                    )
                }
                storeFile = file("debug.keystore")
                storePassword = "android"
                keyAlias = "androiddebugkey"
                keyPassword = "android"
            }
        }
    }

    buildTypes {
        release {
            // v1.29.0: R8 minify + resource shrinking on. Keep rules in
            // proguard-rules.pro cover the JS bridge and entry points;
            // Media3/AppCompat ship their own consumer rules.
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = signingConfigs.getByName("release")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

// Copy freshly built web assets into the Android assets folder before every
// build. This makes it impossible to ship an APK with stale/missing JS chunks.
abstract class SyncWebAssets : DefaultTask() {
    @get:InputFiles
    abstract val sourceDir: DirectoryProperty

    @TaskAction
    fun sync() {
        val src = sourceDir.get().asFile
        val dst = File(project.projectDir, "src/main/assets/web")
        if (!src.exists()) throw GradleException("web/dist not found: ${src.absolutePath}")
        dst.deleteRecursively()
        src.copyRecursively(dst, overwrite = true)
        logger.lifecycle("Synced web assets: ${src.absolutePath} -> ${dst.absolutePath}")
    }
}

val syncWebAssets by tasks.registering(SyncWebAssets::class) {
    sourceDir.set(file("../../web/dist"))
}

tasks.named("preBuild") {
    dependsOn(syncWebAssets)
}

dependencies {
    implementation("androidx.work:work-runtime:2.9.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.webkit:webkit:1.11.0")
    // Internal player (v1.27.0): Media3 ExoPlayer + UI + HLS.
    implementation("androidx.media3:media3-exoplayer:1.4.1")
    implementation("androidx.media3:media3-exoplayer-hls:1.4.1")
    implementation("androidx.media3:media3-ui:1.4.1")
    testImplementation("junit:junit:4.13.2")
}

configurations.all {
    exclude(group = "org.jetbrains.kotlin", module = "kotlin-stdlib-jdk7")
    exclude(group = "org.jetbrains.kotlin", module = "kotlin-stdlib-jdk8")
}
