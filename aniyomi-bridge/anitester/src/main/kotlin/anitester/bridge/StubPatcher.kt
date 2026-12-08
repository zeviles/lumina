package anitester.bridge

/*
 * Lumina: softens the Android stub classes in the built bridge jar (run by scripts/build-bridge.mjs).
 *
 *   java -jar lumina-aniyomi-bridge.jar patchstubs <in.jar> <out.jar>
 *
 * The Android API the bridge doesn't implement itself comes from a stub jar whose every method throws
 * RuntimeException("Stub!"), constructors included. Extensions routinely touch such APIs in passing
 * (subclassing WebChromeClient, setting a view flag, posting to a Handler…) where doing nothing is the
 * right desktop behaviour. So, in every stub method:
 *   - constructors run their superclass constructor and return;
 *   - void methods do nothing;
 *   - boolean and number methods return false / 0;
 *   - methods returning an object throw UnsupportedOperationException naming the API, so a real gap
 *     reads clearly instead of "Stub!";
 *   - but a stub method with a real body in lumina.android.StubImpls (same name scheme, see there) calls it.
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import org.objectweb.asm.ClassReader
import org.objectweb.asm.ClassWriter
import org.objectweb.asm.Opcodes
import org.objectweb.asm.Type
import org.objectweb.asm.tree.AbstractInsnNode
import org.objectweb.asm.tree.ClassNode
import org.objectweb.asm.tree.InsnList
import org.objectweb.asm.tree.InsnNode
import org.objectweb.asm.tree.LdcInsnNode
import org.objectweb.asm.tree.MethodInsnNode
import org.objectweb.asm.tree.MethodNode
import org.objectweb.asm.tree.TypeInsnNode
import java.io.File
import java.util.zip.ZipEntry
import java.util.zip.ZipFile
import java.util.zip.ZipOutputStream

object StubPatcher {
    private val PREFIXES = listOf("android/", "com/android/", "dalvik/")

    private const val IMPLS = "lumina/android/StubImpls"

    /** StubImpls' methods by "name + descriptor". */
    private var impls: Set<String> = emptySet()

    fun run(input: File, output: File) {
        var classes = 0
        var methods = 0
        ZipFile(input).use { zip ->
            zip.getEntry("$IMPLS.class")?.let { e ->
                val node = ClassNode().also { ClassReader(zip.getInputStream(e).readBytes()).accept(it, ClassReader.SKIP_CODE) }
                impls = node.methods.filter { it.access and Opcodes.ACC_STATIC != 0 }.map { it.name + it.desc }.toSet()
            }
            ZipOutputStream(output.outputStream().buffered()).use { out ->
                for (e in zip.entries()) {
                    var bytes = zip.getInputStream(e).readBytes()
                    if (e.name.endsWith(".class") && PREFIXES.any { e.name.startsWith(it) }) {
                        val patched = patch(bytes)
                        if (patched != null) {
                            bytes = patched.first
                            classes++
                            methods += patched.second
                        }
                    }
                    out.putNextEntry(ZipEntry(e.name).apply { time = e.time })
                    out.write(bytes)
                    out.closeEntry()
                }
            }
        }
        System.err.println("patchstubs: softened $methods stub methods in $classes Android classes (${impls.size} with real bodies)")
    }

    private fun isStub(m: MethodNode) = m.instructions.any { it is LdcInsnNode && it.cst == "Stub!" }

    private fun patch(bytes: ByteArray): Pair<ByteArray, Int>? {
        val node = ClassNode().also { ClassReader(bytes).accept(it, 0) }
        var count = 0
        for (m in node.methods) {
            if (m.instructions.size() == 0 || !isStub(m)) continue
            if (m.name == "<init>") {
                if (!softenConstructor(m)) continue
            } else {
                m.instructions = redirect(node.name, m) ?: body(node.name, m)
                m.tryCatchBlocks.clear()
                m.localVariables?.clear()
            }
            count++
        }
        if (count == 0) return null
        return ClassWriter(ClassWriter.COMPUTE_MAXS).also { node.accept(it) }.toByteArray() to count
    }

    /** Keeps the superclass constructor call and drops the `throw new RuntimeException("Stub!")` after it. */
    private fun softenConstructor(m: MethodNode): Boolean {
        val ldc = m.instructions.first { it is LdcInsnNode && it.cst == "Stub!" }
        val dup = ldc.previous ?: return false
        val new = dup.previous as? TypeInsnNode ?: return false
        if (new.opcode != Opcodes.NEW || dup.opcode != Opcodes.DUP) return false
        // Everything before the NEW must include the super/this constructor call.
        var i: AbstractInsnNode? = new.previous
        var hasSuper = false
        while (i != null) {
            if (i is MethodInsnNode && i.opcode == Opcodes.INVOKESPECIAL && i.name == "<init>") hasSuper = true
            i = i.previous
        }
        if (!hasSuper) return false
        var n: AbstractInsnNode? = new
        while (n != null) {
            val next = n.next
            m.instructions.remove(n)
            n = next
        }
        m.instructions.add(InsnNode(Opcodes.RETURN))
        m.tryCatchBlocks.clear()
        return true
    }

    /** A call to StubImpls' body for this method, when it has one. */
    private fun redirect(owner: String, m: MethodNode): InsnList? {
        val static = m.access and Opcodes.ACC_STATIC != 0
        val args = Type.getArgumentTypes(m.desc)
        val params = if (static) args else arrayOf(Type.getObjectType(owner)) + args
        val desc = Type.getMethodDescriptor(Type.getReturnType(m.desc), *params)
        val name = owner.replace('/', '_') + "__" + m.name
        if (name + desc !in impls) return null
        return InsnList().apply {
            var slot = 0
            for (t in params) {
                add(org.objectweb.asm.tree.VarInsnNode(t.getOpcode(Opcodes.ILOAD), slot))
                slot += t.size
            }
            add(MethodInsnNode(Opcodes.INVOKESTATIC, IMPLS, name, desc, false))
            add(InsnNode(Type.getReturnType(m.desc).getOpcode(Opcodes.IRETURN)))
        }
    }

    private fun body(owner: String, m: MethodNode): InsnList = InsnList().apply {
        when (Type.getReturnType(m.desc).sort) {
            Type.VOID -> add(InsnNode(Opcodes.RETURN))
            Type.BOOLEAN, Type.BYTE, Type.CHAR, Type.SHORT, Type.INT -> { add(InsnNode(Opcodes.ICONST_0)); add(InsnNode(Opcodes.IRETURN)) }
            Type.LONG -> { add(InsnNode(Opcodes.LCONST_0)); add(InsnNode(Opcodes.LRETURN)) }
            Type.FLOAT -> { add(InsnNode(Opcodes.FCONST_0)); add(InsnNode(Opcodes.FRETURN)) }
            Type.DOUBLE -> { add(InsnNode(Opcodes.DCONST_0)); add(InsnNode(Opcodes.DRETURN)) }
            else -> {
                add(TypeInsnNode(Opcodes.NEW, "java/lang/UnsupportedOperationException"))
                add(InsnNode(Opcodes.DUP))
                add(LdcInsnNode("Lumina doesn't provide Android's ${owner.replace('/', '.')}.${m.name} yet"))
                add(MethodInsnNode(Opcodes.INVOKESPECIAL, "java/lang/UnsupportedOperationException", "<init>", "(Ljava/lang/String;)V", false))
                add(InsnNode(Opcodes.ATHROW))
            }
        }
    }
}
