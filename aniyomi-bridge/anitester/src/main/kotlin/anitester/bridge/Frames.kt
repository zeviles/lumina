package anitester.bridge

/*
 * Lumina: adds stack-map frames to the classes dex2jar produces.
 *
 * dex2jar writes Java 7+ class files without StackMapTable attributes, so the JVM's verifier rejects
 * them; turning verification off instead lets broken bytecode crash the whole JVM (dex code reuses
 * registers with different types). Recomputing frames with ASM gives valid, verifiable classes: a
 * method that's still wrong now fails with a VerifyError for that call, not a crash.
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import io.github.oshai.kotlinlogging.KotlinLogging
import org.objectweb.asm.ClassReader
import org.objectweb.asm.ClassWriter
import org.objectweb.asm.Opcodes
import org.objectweb.asm.tree.ClassNode
import org.objectweb.asm.tree.MethodInsnNode
import java.io.File
import java.util.zip.ZipEntry
import java.util.zip.ZipFile
import java.util.zip.ZipOutputStream

private val logger = KotlinLogging.logger {}

/**
 * Rewrites [jar] in place with computed frames. Classes ASM can't handle are kept as they were.
 * With the [apk] it came from, also repairs constructor calls R8 shortened (see [SuperInits]).
 */
fun addFrames(jar: File, apk: File? = null) {
    val classes = LinkedHashMap<String, ByteArray>()
    val others = LinkedHashMap<String, ByteArray>()
    ZipFile(jar).use { zip ->
        for (e in zip.entries()) {
            if (e.isDirectory) continue
            val bytes = zip.getInputStream(e).use { it.readBytes() }
            if (e.name.endsWith(".class")) classes[e.name.removeSuffix(".class")] = bytes else others[e.name] = bytes
        }
    }
    if (apk != null) runCatching { SuperInits.repair(apk, classes) }.onFailure { logger.warn { "Constructor repair failed: $it" } }
    runCatching { SuperInits.repairThisInits(classes) }.onFailure { logger.warn { "Superclass constructor repair failed: $it" } }
    runCatching { SuperInits.repairNewInits(classes) }.onFailure { logger.warn { "Constructor call repair failed: $it" } }
    val hierarchy = Hierarchy(classes)
    runCatching { markInterfaceCalls(classes, hierarchy) }.onFailure { logger.warn { "Interface call repair failed: $it" } }
    var failed = 0
    val out = File(jar.parentFile, jar.name + ".frames")
    ZipOutputStream(out.outputStream().buffered()).use { zos ->
        for ((name, bytes) in classes) {
            val rewritten = try {
                val reader = ClassReader(bytes)
                // No reader in the constructor: with one, ASM copies unchanged methods as-is (no frames).
                val writer = object : ClassWriter(COMPUTE_FRAMES) {
                    override fun getCommonSuperClass(type1: String, type2: String) = hierarchy.common(type1, type2)
                }
                reader.accept(writer, ClassReader.SKIP_FRAMES)
                writer.toByteArray()
            } catch (t: Throwable) {
                failed++
                logger.warn { "Couldn't compute frames for $name: $t" }
                bytes
            }
            zos.putNextEntry(ZipEntry("$name.class"))
            zos.write(rewritten)
            zos.closeEntry()
        }
        for ((name, bytes) in others) {
            zos.putNextEntry(ZipEntry(name))
            zos.write(bytes)
            zos.closeEntry()
        }
    }
    if (!jar.delete() || !out.renameTo(jar)) error("Couldn't replace ${jar.name}")
    logger.info { "Frames computed for ${classes.size - failed}/${classes.size} classes in ${jar.name}" }
}

/**
 * Dex doesn't record whether a called method belongs to an interface, so dex2jar writes every call as a
 * class method call. The JVM rejects that for interface methods (IncompatibleClassChangeError: "must be
 * InterfaceMethodref constant"), e.g. the static Job.cancel$default of newer kotlinx-coroutines.
 * Mark each call whose owner is an interface.
 */
private fun markInterfaceCalls(classes: MutableMap<String, ByteArray>, hierarchy: Hierarchy) {
    var fixed = 0
    for (name in classes.keys.toList()) {
        val node = ClassNode().also { ClassReader(classes[name]).accept(it, 0) }
        var changed = false
        for (m in node.methods) {
            for (i in m.instructions) {
                if (i !is MethodInsnNode || i.itf || i.owner.startsWith("[")) continue
                if (i.opcode != Opcodes.INVOKESTATIC && i.opcode != Opcodes.INVOKESPECIAL) continue
                if (hierarchy.isInterface(i.owner)) {
                    i.itf = true
                    changed = true
                }
            }
        }
        if (changed) {
            classes[name] = ClassWriter(0).also { node.accept(it) }.toByteArray()
            fixed++
        }
    }
    if (fixed > 0) logger.info { "Marked interface method calls in $fixed classes" }
}

/**
 * Super-class / interface lookups for ASM, read from class bytes (the extension's own, then the
 * bridge's classpath), so nothing gets loaded or initialized while frames are computed.
 */
private class Hierarchy(private val local: Map<String, ByteArray>) {
    private class Info(val superName: String?, val interfaces: List<String>, val isInterface: Boolean)

    private val cache = HashMap<String, Info?>()
    private val loader = Hierarchy::class.java.classLoader

    private fun info(name: String): Info? = cache.getOrPut(name) {
        val bytes = local[name] ?: runCatching {
            (loader.getResourceAsStream("$name.class") ?: ClassLoader.getSystemResourceAsStream("$name.class"))
                ?.use { it.readBytes() }
        }.getOrNull()
        if (bytes == null) {
            // JDK classes aren't readable as resources on every runtime: fall back to reflection without initializing.
            runCatching {
                val c = Class.forName(name.replace('/', '.'), false, loader)
                Info(
                    c.superclass?.name?.replace('.', '/'),
                    c.interfaces.map { it.name.replace('.', '/') },
                    c.isInterface,
                )
            }.getOrNull()
        } else {
            val r = ClassReader(bytes)
            Info(r.superName, r.interfaces.toList(), r.access and Opcodes.ACC_INTERFACE != 0)
        }
    }

    fun isInterface(name: String): Boolean = info(name)?.isInterface == true

    private fun supers(name: String): List<String> {
        val out = mutableListOf<String>()
        var n: String? = name
        while (n != null) {
            out += n
            n = info(n)?.superName
        }
        return out
    }

    private fun isAssignable(to: String, from: String): Boolean {
        if (to == from) return true
        val seen = HashSet<String>()
        val queue = ArrayDeque(listOf(from))
        while (queue.isNotEmpty()) {
            val n = queue.removeFirst()
            if (!seen.add(n)) continue
            if (n == to) return true
            val i = info(n) ?: continue
            i.superName?.let(queue::add)
            queue.addAll(i.interfaces)
        }
        return false
    }

    fun common(a: String, b: String): String {
        if (isAssignable(a, b)) return a
        if (isAssignable(b, a)) return b
        if (info(a)?.isInterface == true || info(b)?.isInterface == true) return "java/lang/Object"
        val chainB = supers(b).toSet()
        return supers(a).firstOrNull { it in chainB } ?: "java/lang/Object"
    }
}
