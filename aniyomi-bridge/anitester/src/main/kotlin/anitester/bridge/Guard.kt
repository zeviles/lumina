@file:Suppress("DEPRECATION", "removal")

package anitester.bridge

import java.io.File
import java.io.FilePermission
import java.net.URLClassLoader
import java.nio.file.LinkPermission
import java.nio.file.Path
import java.security.Permission
import java.util.concurrent.CopyOnWriteArraySet

/**
 * Lumina: keeps extensions in their own corner. An APK is somebody else's code and runs in this process, which could
 * otherwise read and change every file of the user and start programs. Allowed: the bridge's folder, the folder with
 * the APKs, Java's own files and the fonts (read). Nothing may be started, and an extension can't load native code or
 * switch this off.
 *
 * Needs `-Djava.security.manager=allow` (main.ts). Java 24 drops the security manager: stay on 21 or replace this first.
 */
internal object Guard {
    private val windows = System.getProperty("os.name").startsWith("Windows")
    private val own = CopyOnWriteArraySet<Path>()
    private val readable = CopyOnWriteArraySet<Path>()
    private var manager: Manager? = null

    fun install() {
        val home = File("").absoluteFile
        // Temporary files too: the shared folder is full of other programs' files.
        val tmp = File(home, "tmp").also { it.mkdirs() }
        System.setProperty("java.io.tmpdir", tmp.path)
        own.add(clean(home.path))
        readable.add(clean(System.getProperty("java.home")))
        System.getProperty("java.class.path").split(File.pathSeparator).filter { it.isNotBlank() }.forEach { readable.add(clean(it)) }
        if (windows) readable.add(clean((System.getenv("SystemRoot") ?: "C:\\Windows") + "\\Fonts"))
        manager = Manager()
        System.setSecurityManager(manager)
    }

    /** The folder an APK lies in. Only told by Lumina itself (a request), never by an extension. */
    fun allow(dir: File?) {
        if (manager?.byExtension() == true) throw SecurityException("Not for extensions")
        if (dir != null) own.add(clean(dir.path))
    }

    private fun clean(p: String): Path = Path.of(if (windows) p.lowercase() else p).toAbsolutePath().normalize()

    private fun check(file: String, write: Boolean) {
        val p = runCatching { clean(file) }.getOrNull() ?: throw SecurityException("Not a path: $file")
        val inside = own.any { p.startsWith(it) } || (!write && readable.any { p.startsWith(it) })
        // The quick-start file holds compiled classes for the next start: only Java itself writes it.
        val quick = write && p.fileName?.toString()?.contains(".jsa") == true
        if (!inside || quick) throw SecurityException("Extensions can't use files outside Lumina: $file")
    }

    private class Manager : SecurityManager() {
        /** Whether the code that asked (past Java's own) is an extension's. */
        fun byExtension(): Boolean {
            for (c in classContext) {
                if (c === Manager::class.java || c === Guard::class.java) continue
                val l = c.classLoader ?: continue
                if (l === ClassLoader.getPlatformClassLoader()) continue
                return l is URLClassLoader
            }
            return false
        }

        override fun checkRead(file: String) = check(file, false)

        override fun checkRead(file: String, context: Any?) = check(file, false)

        override fun checkWrite(file: String) = check(file, true)

        override fun checkDelete(file: String) = check(file, true)

        override fun checkExec(cmd: String) = throw SecurityException("Extensions can't start programs")

        override fun checkLink(lib: String) {
            if (byExtension()) throw SecurityException("Extensions can't load native code")
        }

        override fun checkExit(status: Int) {
            if (byExtension()) throw SecurityException("Extensions can't close the bridge")
        }

        override fun checkPackageAccess(pkg: String) {
            if ((pkg == "sun.misc" || pkg == "anitester.bridge" || pkg.startsWith("jdk.internal")) && byExtension()) throw SecurityException("Not for extensions: $pkg")
        }

        // Network is what extensions are for; Java's default would look up every address first.
        override fun checkConnect(host: String?, port: Int) {}

        override fun checkConnect(host: String?, port: Int, context: Any?) {}

        override fun checkPermission(perm: Permission) {
            when {
                perm is FilePermission -> perm.actions.split(',').forEach { if (it == "execute") checkExec(perm.name) else check(perm.name, it != "read" && it != "readlink") }
                perm is LinkPermission -> throw SecurityException("Extensions can't make links")
                perm.name == "setSecurityManager" -> throw SecurityException("The guard stays on")
                perm.name.startsWith("loadLibrary.") -> checkLink(perm.name)
            }
        }

        override fun checkPermission(perm: Permission, context: Any?) = checkPermission(perm)
    }
}
