import com.github.jengelman.gradle.plugins.shadow.tasks.ShadowJar
import org.jetbrains.kotlin.gradle.tasks.KotlinCompile
import proguard.gradle.ProGuardTask
import java.io.BufferedReader

plugins {
    application
    alias(libs.plugins.buildconfig)
    alias(libs.plugins.kotlin.jvm)
    alias(libs.plugins.kotlin.serialization)
    alias(libs.plugins.shadow)
}

dependencies {

    // Dependencies of Aniyomi, some are duplicate from root build.gradle.kts
    // keeping it here for reference
    implementation(libs.injekt.core)
    implementation(libs.jsoup)
    implementation(libs.rxjava)
    implementation(libs.bundles.okhttp)
    // Local servers that newer extensions start (animesource.model.HttpServer)
    implementation(libs.nanohttpd)

    // AndroidCompat
    implementation(project(":AndroidCompat"))
    implementation(project(":AndroidCompat:Config"))

    // Cloudflare interceptor
    implementation(project(":playwright-utils"))

    // Testing
    testImplementation(kotlin("test-junit5"))
}

// Lumina: the jar starts the JSON bridge. The original CLI is still inside (anitester.MainKt).
val MainClass = "anitester.bridge.BridgeKt"
application {
    mainClass.set(MainClass)
}

sourceSets {
    main {
        resources {
            srcDir("src/main/resources")
        }
    }
}

// should be bumped with each stable release
val anitesterVersion = "v2.6.1"

// counts commit count on master
val anitesterRevision = runCatching {
    System.getenv("ProductRevision") ?: Runtime
        .getRuntime()
        .exec(arrayOf("git", "rev-list", "HEAD", "--count"))
        .run {
            waitFor()
            val output = inputStream.bufferedReader().use(BufferedReader::readText)
            destroy()
            "r" + output.trim()
        }
}.getOrDefault("r0")

val String.wrapped get() = """"$this""""

buildConfig {
    className("BuildConfig")
    packageName("anitester")

    useKotlinOutput()

    buildConfigField("String", "NAME", rootProject.name.wrapped)
    buildConfigField("String", "VERSION", anitesterVersion.wrapped)
    buildConfigField("String", "REVISION", anitesterRevision.wrapped)
}

tasks {
    shadowJar {
        dependencies {
            exclude(
                // Useless icu-related files
                "com/ibm/icu/impl/data/icudt*/*/*",
                // Useless and heavy files from playwright-bundle
                "driver/*/node*",
                "driver/linux*/",
                "driver/mac/",
                "driver/mac-arm64/",
                // Native parts for systems Lumina's bridge doesn't run on
                "com/sun/jna/aix*/", "com/sun/jna/*bsd*/", "com/sun/jna/sunos*/", "com/sun/jna/dragonfly*/", "com/sun/jna/darwin*/",
                "driver/win32_x64/",
            )
        }
        manifest {
            attributes(
                mapOf(
                    "Main-Class" to MainClass,
                    "Implementation-Title" to rootProject.name,
                    "Implementation-Vendor" to "The Tachiyomi Open Source Project",
                    "Specification-Version" to anitesterVersion,
                    "Implementation-Version" to anitesterRevision,
                ),
            )
        }
        archiveBaseName.set("lumina-aniyomi-bridge")
        archiveVersion.set("")
        archiveClassifier.set("")
    }

    withType<KotlinCompile> {
        compilerOptions {
            optIn = listOf(
                "kotlin.RequiresOptIn",
                "kotlinx.coroutines.ExperimentalCoroutinesApi",
                "kotlinx.coroutines.InternalCoroutinesApi",
                "kotlinx.serialization.ExperimentalSerializationApi",
                "kotlin.io.path.ExperimentalPathApi",
            )
        }
    }

    test {
        useJUnitPlatform()
        testLogging {
            showStandardStreams = true
            events("passed", "skipped", "failed")
        }
    }

    withType<ShadowJar> {
        destinationDirectory.set(File("$rootDir/anitester/build"))
    }


    withType<ProcessResources> {
        duplicatesStrategy = DuplicatesStrategy.INCLUDE
    }

    register<ProGuardTask>("optimizeShadowJar") {
        group = "shadow"
        val shadowJar = getByName("shadowJar")
        dependsOn(shadowJar)
        val shadowJars = shadowJar.outputs.files
        injars(shadowJars)
        outjars(
            shadowJars.map { file ->
                File(file.parentFile, "min/" + file.name)
            },
        )
        val javaHome = System.getProperty("java.home")
        libraryjars("$javaHome/jmods")
        configuration("proguard-rules.pro")
    }
}
