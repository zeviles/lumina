package anitester.bridge

/*
 * Lumina: a development check that the bridge can run every extension in a set of APKs.
 *
 *   java -jar lumina-aniyomi-bridge.jar linkcheck <apk folder> <report.txt>
 *
 * Each APK is converted exactly as the app converts it. Then every class, method and field it refers to
 * outside itself is looked up in the bridge (the Android and Aniyomi/Mihon APIs it provides), and every
 * class of the extension is loaded and verified by the JVM. A missing API shows up here as it would in the
 * app ("NoSuchMethodError", "NoClassDefFoundError", "Call to wrong <init> method" …), but before anyone
 * installs the extension. The report counts each problem by how many extensions have it.
 */

import anitester.util.PackageTools
import org.objectweb.asm.ClassReader
import org.objectweb.asm.Opcodes
import org.objectweb.asm.Type
import org.objectweb.asm.tree.ClassNode
import org.objectweb.asm.tree.FieldInsnNode
import org.objectweb.asm.tree.MethodInsnNode
import org.objectweb.asm.tree.TypeInsnNode
import java.io.File
import java.net.URLClassLoader
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.zip.ZipFile

object LinkCheck {
    fun run(dir: File, report: File) {
        val apks = dir.listFiles { f -> f.name.endsWith(".apk") }?.sortedBy { it.name } ?: emptyList()
        val problems = ConcurrentHashMap<String, MutableSet<String>>()
        val done = AtomicInteger()
        val pool = Executors.newFixedThreadPool(Runtime.getRuntime().availableProcessors().coerceIn(2, 6))
        for (apk in apks) {
            pool.submit {
                val found = runCatching { check(apk) }.getOrElse { listOf("CONVERT " + describe(it)) }
                for (p in found) problems.computeIfAbsent(p) { ConcurrentHashMap.newKeySet() }.add(apk.nameWithoutExtension)
                val n = done.incrementAndGet()
                if (n % 25 == 0) System.err.println("linkcheck: $n/${apks.size}")
            }
        }
        pool.shutdown()
        pool.awaitTermination(6, TimeUnit.HOURS)
        val clean = apks.size - problems.values.flatten().toSet().size
        report.writeText(
            buildString {
                appendLine("Checked ${apks.size} extensions: $clean without problems.")
                for ((p, exts) in problems.entries.sortedByDescending { it.value.size }) {
                    appendLine("[${exts.size}] $p")
                    appendLine("      e.g. " + exts.sorted().take(4).joinToString(", "))
                }
            },
        )
        System.err.println("linkcheck: report written to $report")
    }

    private fun describe(t: Throwable): String =
        "${t.javaClass.simpleName}: ${t.message?.lineSequence()?.firstOrNull()?.take(220)}"

    private fun check(apk: File): List<String> {
        val work = File(System.getProperty("java.io.tmpdir"), "lumina-linkcheck").also { it.mkdirs() }
        val jar = File(work, apk.nameWithoutExtension + ".jar").also { it.delete() }
        try {
            PackageTools.dex2jar(apk, jar)
            copyAssets(apk, jar)
            addFrames(jar, apk)
            val classes = HashMap<String, ByteArray>()
            ZipFile(jar).use { z ->
                for (e in z.entries()) if (e.name.endsWith(".class")) classes[e.name.removeSuffix(".class")] = z.getInputStream(e).readBytes()
            }
            val out = LinkedHashSet<String>()
            URLClassLoader(arrayOf(jar.toURI().toURL()), LinkCheck::class.java.classLoader).use { loader ->
                for ((name, bytes) in classes) {
                    val node = ClassNode().also { ClassReader(bytes).accept(it, ClassReader.SKIP_DEBUG) }
                    refs(node, classes, loader, out)
                }
                for (name in classes.keys) {
                    // Bundled libraries (Kotlin, Rhino…) may have initializers that fail on Android too; not a bridge gap.
                    if (name.startsWith("kotlin/") || name.startsWith("kotlinx/") || name.startsWith("org/mozilla/")) continue
                    try {
                        // Initializing links (and so verifies) the class, as the first real use would.
                        Class.forName(name.replace('/', '.'), true, loader).declaredMethods
                    } catch (t: ExceptionInInitializerError) {
                        // A static initializer that needs a site or Android state is not a bridge problem,
                        // unless it failed for want of an API.
                        (t.cause as? LinkageError)?.let { out += "INIT ${it.javaClass.simpleName}: ${normalize(it.message)}" }
                    } catch (t: LinkageError) {
                        out += "LOAD ${t.javaClass.simpleName}: ${normalize(t.message)}"
                    } catch (t: Throwable) {
                        // Anything else comes from the extension's own code.
                    }
                }
            }
            return out.toList()
        } finally {
            if (System.getProperty("lumina.keepjars") == null) jar.delete()
        }
    }

    /** Obfuscated names differ per extension; keep the part that names the bridge's API. */
    private fun normalize(msg: String?): String {
        val m = msg?.lineSequence()?.firstOrNull() ?: return "?"
        return m.replace(Regex("""Location:.*"""), "").replace(Regex("""\b[a-z]{1,2}\d?\b(?=[.(:])"""), "_").take(240)
    }

    private fun refs(node: ClassNode, own: Map<String, ByteArray>, loader: ClassLoader, out: MutableSet<String>) {
        fun owned(t: String) = t in own || t.startsWith("[")
        val types = HashSet<String>()
        node.superName?.let { types += it }
        types += node.interfaces
        for (m in node.methods) {
            for (i in m.instructions) {
                when (i) {
                    is MethodInsnNode -> if (!owned(i.owner)) {
                        types += i.owner
                        if (!hasMethod(i.owner, i.name, i.desc, loader, out)) out += "METHOD ${i.owner.replace('/', '.')}.${i.name}${i.desc}"
                    }
                    is FieldInsnNode -> if (!owned(i.owner)) {
                        types += i.owner
                        if (!hasField(i.owner, i.name, loader, out)) out += "FIELD ${i.owner.replace('/', '.')}.${i.name}"
                    }
                    is TypeInsnNode -> Type.getObjectType(i.desc).let { t -> if (t.sort == Type.OBJECT) types += t.internalName }
                }
            }
        }
        for (t in types) if (!owned(t) && load(t, loader) == null) out += "CLASS ${t.replace('/', '.')}"
    }

    private val cache = ConcurrentHashMap<Pair<ClassLoader, String>, Any>()
    private val NONE = Any()

    private fun load(internal: String, loader: ClassLoader): Class<*>? {
        // Only the bridge's own classes are shared; cache on the bridge loader.
        val key = (LinkCheck::class.java.classLoader as ClassLoader) to internal
        val c = cache.getOrPut(key) { runCatching { Class.forName(internal.replace('/', '.'), false, loader) }.getOrNull() ?: NONE }
        return c as? Class<*>
    }

    private fun hasMethod(owner: String, name: String, desc: String, loader: ClassLoader, out: MutableSet<String>): Boolean {
        val c = load(owner, loader) ?: return true // reported as a missing class
        if (c.isArray) return true
        if (name == "<init>") return members(c, out) { k -> k.declaredConstructors.any { Type.getConstructorDescriptor(it) == desc } }
        if (name == "<clinit>") return true
        // Signature-polymorphic methods (MethodHandle.invoke…) accept any descriptor.
        if (owner == "java/lang/invoke/MethodHandle" || owner == "java/lang/invoke/VarHandle") return true
        val seen = HashSet<Class<*>>()
        val queue = ArrayDeque<Class<*>>().apply { add(c) }
        while (queue.isNotEmpty()) {
            val k = queue.removeFirst()
            if (!seen.add(k)) continue
            if (members(k, out) { x -> x.declaredMethods.any { it.name == name && Type.getMethodDescriptor(it) == desc } }) {
                if (isStub(k, name, desc)) out += "STUB ${k.name}.$name$desc"
                return true
            }
            k.superclass?.let { queue += it }
            queue += k.interfaces
        }
        if (c.isInterface && Any::class.java.methods.any { it.name == name && Type.getMethodDescriptor(it) == desc }) return true
        return false
    }

    private val stubs = ConcurrentHashMap<Class<*>, Set<String>>()

    /** Is this an Android API the bridge only has as a stub (it throws "Lumina doesn't provide…")? */
    private fun isStub(c: Class<*>, name: String, desc: String): Boolean {
        val set = stubs.getOrPut(c) {
            val bytes = c.classLoader?.getResourceAsStream(c.name.replace('.', '/') + ".class")?.use { it.readBytes() }
                ?: return@getOrPut emptySet()
            val node = ClassNode().also { ClassReader(bytes).accept(it, ClassReader.SKIP_DEBUG) }
            node.methods.filter { m -> m.instructions.any { it is org.objectweb.asm.tree.LdcInsnNode && (it.cst as? String)?.startsWith("Lumina doesn't provide") == true } }
                .map { it.name + it.desc }.toSet()
        }
        return (name + desc) in set
    }

    private fun hasField(owner: String, name: String, loader: ClassLoader, out: MutableSet<String>): Boolean {
        val c = load(owner, loader) ?: return true

        val seen = HashSet<Class<*>>()
        val queue = ArrayDeque<Class<*>>().apply { add(c) }
        while (queue.isNotEmpty()) {
            val k = queue.removeFirst()
            if (!seen.add(k)) continue
            if (members(k, out) { x -> x.declaredFields.any { it.name == name } }) return true
            k.superclass?.let { queue += it }
            queue += k.interfaces
        }
        return false
    }
}

/** Reflection on a bridge class whose own signatures name a class the bridge lacks fails: report that. */
private inline fun members(c: Class<*>, out: MutableSet<String>, test: (Class<*>) -> Boolean): Boolean = try {
    test(c)
} catch (e: LinkageError) {
    out += "BRIDGE ${c.name} needs ${e.message?.replace('/', '.')}"
    true
}
