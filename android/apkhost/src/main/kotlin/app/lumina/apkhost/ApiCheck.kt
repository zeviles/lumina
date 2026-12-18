package app.lumina.apkhost

import java.io.File
import java.util.zip.ZipFile

private val API_CLASS = Regex("L(eu/kanade/tachiyomi/(?:source|animesource|network|util)/[A-Za-z0-9_/$]+);")

/**
 * Classes of the Mihon / Aniyomi API that an extension names but this version of Lumina doesn't have: it was built
 * for a newer API and would fail as soon as it's used (it still loads). An update like that isn't installed over a
 * working version. Reads the type names straight from the APK's dex files. Keep both copies (bridge, apkhost) the same.
 */
internal fun missingApi(apk: File, loader: ClassLoader): List<String> = ZipFile(apk).use { zip ->
    zip.entries().asSequence().filter { it.name.startsWith("classes") && it.name.endsWith(".dex") }
        .flatMap { e -> API_CLASS.findAll(String(zip.getInputStream(e).use { it.readBytes() }, Charsets.ISO_8859_1)).map { it.groupValues[1] }.toList() }
        .distinct().map { it.replace('/', '.') }
        .filter { name -> runCatching { Class.forName(name, false, loader) }.isFailure }
        .toList()
}
