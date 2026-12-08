package anitester.bridge

/*
 * Lumina: makes android.view.View constructible.
 *
 * The Android classes come from a stub jar whose methods all throw "Stub!", constructors included.
 * Extensions pass a WebView where a View is expected (Android's WebView is a View), so the bridge's
 * working WebView must extend View, which means calling a View constructor. Before anything loads
 * View, this defines a copy whose constructors only call Object(); every other View method is still
 * the stub. Must run first thing in main().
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
import org.objectweb.asm.tree.InsnList
import org.objectweb.asm.tree.InsnNode
import org.objectweb.asm.tree.MethodInsnNode
import org.objectweb.asm.tree.VarInsnNode
import java.lang.invoke.MethodHandles

private val logger = KotlinLogging.logger {}

internal object AndroidStubs {
    /** Classes to make constructible, each with a class from the same package to define it through. */
    private val targets = listOf("android/view/View" to "android.view.ViewDebug")

    fun install() {
        val loader = AndroidStubs::class.java.classLoader
        for ((name, anchor) in targets) {
            runCatching {
                val bytes = loader.getResourceAsStream("$name.class")?.use { it.readBytes() } ?: return@runCatching
                val node = ClassNode().also { ClassReader(bytes).accept(it, 0) }
                for (m in node.methods) {
                    if (m.name != "<init>") continue
                    m.instructions = InsnList().apply {
                        add(VarInsnNode(Opcodes.ALOAD, 0))
                        add(MethodInsnNode(Opcodes.INVOKESPECIAL, node.superName, "<init>", "()V", false))
                        add(InsnNode(Opcodes.RETURN))
                    }
                    m.tryCatchBlocks.clear()
                    m.localVariables?.clear()
                    m.maxStack = 1
                }
                val patched = ClassWriter(ClassWriter.COMPUTE_MAXS).also { node.accept(it) }.toByteArray()
                // A lookup in the same package and loader can define the class, as long as it isn't loaded yet.
                val lookup = MethodHandles.privateLookupIn(Class.forName(anchor, false, loader), MethodHandles.lookup())
                lookup.defineClass(patched)
            }.onFailure { logger.warn { "Couldn't make $name constructible: $it" } }
        }
    }
}
