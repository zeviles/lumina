package anitester.bridge

/*
 * Lumina: repairs a pattern R8 leaves in minified extensions (Mihon extensions-lib 1.6 and newer).
 *
 * R8 deletes constructors that only call super(), and creates those objects in dex as
 *     new-instance v0, LFoo;   invoke-direct {v0}, Ljava/lang/Object;-><init>()V
 * Android accepts that; the JVM doesn't (an object must be initialized by its own class's
 * constructor), and dex2jar turns it into `new Object()`, which then breaks wherever a Foo is needed.
 *
 * The fix: read the dex to find these sites, then in the converted classes make each one
 * `new Foo` + `Foo.<init>`, and give Foo the constructor R8 removed (one that just calls super()).
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import com.googlecode.d2j.Method
import com.googlecode.d2j.reader.MultiDexFileReader
import com.googlecode.d2j.reader.Op
import com.googlecode.d2j.visitors.DexClassVisitor
import com.googlecode.d2j.visitors.DexCodeVisitor
import com.googlecode.d2j.visitors.DexFileVisitor
import com.googlecode.d2j.visitors.DexMethodVisitor
import io.github.oshai.kotlinlogging.KotlinLogging
import org.objectweb.asm.ClassReader
import org.objectweb.asm.ClassWriter
import org.objectweb.asm.Opcodes
import org.objectweb.asm.Type
import org.objectweb.asm.tree.ClassNode
import org.objectweb.asm.tree.InsnNode
import org.objectweb.asm.tree.MethodInsnNode
import org.objectweb.asm.tree.MethodNode
import org.objectweb.asm.tree.TypeInsnNode
import org.objectweb.asm.tree.VarInsnNode
import java.io.File
import java.nio.file.Files

private val logger = KotlinLogging.logger {}

internal object SuperInits {
    /** One shortened construction: an object of [real] built with [ctorOwner]'s constructor [desc]. */
    private data class Site(val real: String, val ctorOwner: String, val desc: String)

    private fun internal(desc: String) = desc.removePrefix("L").removeSuffix(";")

    /** Sites per method ("owner.name+desc"), in code order. */
    private fun scan(apk: File): Map<String, List<Site>> {
        val out = HashMap<String, MutableList<Site>>()
        val reader = MultiDexFileReader.open(Files.readAllBytes(apk.toPath()))
        reader.accept(
            object : DexFileVisitor() {
                override fun visit(access: Int, className: String, superClass: String?, interfaces: Array<out String>?): DexClassVisitor {
                    val owner = internal(className)
                    return object : DexClassVisitor() {
                        override fun visitMethod(accessFlags: Int, method: Method): DexMethodVisitor {
                            val key = "$owner.${method.name}${method.desc}"
                            return object : DexMethodVisitor() {
                                override fun visitCode(): DexCodeVisitor = object : DexCodeVisitor() {
                                    val newType = HashMap<Int, String>()

                                    override fun visitTypeStmt(op: Op, a: Int, b: Int, type: String) {
                                        if (op == Op.NEW_INSTANCE) newType[a] = internal(type)
                                    }

                                    override fun visitMethodStmt(op: Op, args: IntArray, method: Method) {
                                        if ((op != Op.INVOKE_DIRECT && op != Op.INVOKE_DIRECT_RANGE) || method.name != "<init>" || args.isEmpty()) return
                                        val real = newType.remove(args[0]) ?: return
                                        // Every construction is kept (in code order) so shortened ones can be told
                                        // apart from ordinary ones of the same class; methods with none shortened are dropped below.
                                        out.getOrPut(key) { mutableListOf() } += Site(real, internal(method.owner), method.desc)
                                    }
                                }
                            }
                        }
                    }
                }
            },
        )
        return out.filterValues { list -> list.any { it.real != it.ctorOwner } }
    }

    /** Rewrites [classes] (internal name → bytes) in place. */
    fun repair(apk: File, classes: MutableMap<String, ByteArray>) {
        val sites = scan(apk)
        if (sites.isEmpty()) return
        var fixed = 0
        val needCtors = HashSet<Site>()
        for ((key, list) in sites) {
            val owner = key.substringBefore('.')
            val bytes = classes[owner] ?: continue
            val node = ClassNode().also { ClassReader(bytes).accept(it, 0) }
            val methodName = key.substringAfter('.').substringBefore('(')
            val methodDesc = "(" + key.substringAfter('(')
            val m = node.methods.firstOrNull { it.name == methodName && it.desc == methodDesc } ?: continue
            if (patchMethod(m, list)) {
                fixed++
                needCtors += list.filter { it.real != it.ctorOwner }
                classes[owner] = ClassWriter(0).also { node.accept(it) }.toByteArray()
            }
        }
        for (s in needCtors) ensureCtor(classes, s.real, s.desc, s.ctorOwner, 0)
        logger.info { "Repaired shortened constructors in $fixed methods of ${apk.name}" }
    }

    /**
     * The same shortcut inside constructors: R8 also removes a middle class's empty constructor and has
     * the subclass call its grandparent's directly (`Generated.<init>` → `i0.<init>` while Generated
     * extends r extends i0). The JVM only allows the direct superclass (or this class), so point the
     * call at the direct superclass and give each class in between the constructor R8 removed.
     * Works on the converted classes alone, so it runs for every extension.
     */
    fun repairThisInits(classes: MutableMap<String, ByteArray>) {
        var fixed = 0
        for (name in classes.keys.toList()) {
            val node = ClassNode().also { ClassReader(classes[name]).accept(it, 0) }
            val parent = node.superName ?: continue
            val wanted = ArrayList<Triple<String, String, String>>() // (direct super, desc, original owner)
            var changed = false
            for (m in node.methods) {
                if (m.name != "<init>") continue
                val call = thisInit(m) ?: continue
                if (call.owner == name || call.owner == parent) continue
                // Only when the target really is an ancestor we can bridge to inside this jar.
                if (!isAncestor(classes, parent, call.owner)) continue
                wanted += Triple(parent, call.desc, call.owner)
                call.owner = parent
                changed = true
            }
            if (!changed) continue
            classes[name] = ClassWriter(0).also { node.accept(it) }.toByteArray()
            for ((sup, desc, target) in wanted) ensureCtor(classes, sup, desc, target, 0)
            fixed++
        }
        if (fixed > 0) logger.info { "Repaired skipped superclass constructors in $fixed classes" }
    }

    /**
     * The shortened construction in its other converted form: `NEW Foo … INVOKESPECIAL Ancestor.<init>`
     * (dex2jar kept the real class on the NEW). Pair each NEW with its <init>; when the <init> belongs to
     * an ancestor, call Foo's own constructor instead and give Foo (and the classes in between) the one
     * R8 removed. Works on the converted classes alone.
     */
    fun repairNewInits(classes: MutableMap<String, ByteArray>) {
        var fixed = 0
        val needCtors = ArrayList<Triple<String, String, String>>()
        for (name in classes.keys.toList()) {
            val node = ClassNode().also { ClassReader(classes[name]).accept(it, 0) }
            var changed = false
            for (m in node.methods) {
                for (n in m.instructions.toArray().filterIsInstance<TypeInsnNode>()) {
                    if (n.opcode != Opcodes.NEW) continue
                    val init = pairedInit(n) ?: continue
                    if (init.owner == n.desc || !isAncestor(classes, n.desc, init.owner)) continue
                    needCtors += Triple(n.desc, init.desc, init.owner)
                    init.owner = n.desc
                    changed = true
                }
            }
            if (changed) {
                classes[name] = ClassWriter(0).also { node.accept(it) }.toByteArray()
                fixed++
            }
        }
        for ((cls, desc, target) in needCtors) ensureCtor(classes, cls, desc, target, 0)
        if (fixed > 0) logger.info { "Repaired constructor calls on new objects in $fixed classes" }
    }

    /** The INVOKESPECIAL <init> that initializes the object [n] creates (nested NEWs counted). */
    private fun pairedInit(n: TypeInsnNode): MethodInsnNode? {
        var depth = 0
        var i = n.next
        while (i != null) {
            if (i is TypeInsnNode && i.opcode == Opcodes.NEW) depth++
            if (i is MethodInsnNode && i.opcode == Opcodes.INVOKESPECIAL && i.name == "<init>") {
                if (depth == 0) return i
                depth--
            }
            i = i.next
        }
        return null
    }

    /** Is [ancestor] [cls] itself or above it, walking only classes in this jar? */
    private fun isAncestor(classes: Map<String, ByteArray>, cls: String, ancestor: String): Boolean {
        var c: String? = cls
        var depth = 0
        while (c != null && depth++ < 32) {
            if (c == ancestor) return true
            val bytes = classes[c] ?: return false
            c = ClassReader(bytes).superName
        }
        return false
    }

    /** The INVOKESPECIAL <init> that initializes `this` in constructor [m]: the first one no NEW is waiting for. */
    private fun thisInit(m: MethodNode): MethodInsnNode? {
        var pending = 0
        for (i in m.instructions) {
            if (i is TypeInsnNode && i.opcode == Opcodes.NEW) pending++
            if (i is MethodInsnNode && i.opcode == Opcodes.INVOKESPECIAL && i.name == "<init>") {
                if (pending == 0) return i
                pending--
            }
        }
        return null
    }

    /**
     * Gives [cls] back the constructor R8 removed: same parameters, calling its direct superclass's
     * (the JVM allows nothing else), which is rebuilt the same way when R8 removed that one too.
     */
    private fun ensureCtor(classes: MutableMap<String, ByteArray>, cls: String, desc: String, target: String, depth: Int) {
        if (cls == target || depth > 16) return
        val bytes = classes[cls] ?: return
        val node = ClassNode().also { ClassReader(bytes).accept(it, 0) }
        if (node.methods.any { it.name == "<init>" && it.desc == desc }) return
        val parent = node.superName ?: return
        ensureCtor(classes, parent, desc, target, depth + 1)
        val ctor = MethodNode(Opcodes.ACC_PUBLIC or Opcodes.ACC_SYNTHETIC, "<init>", desc, null, null)
        ctor.instructions.add(VarInsnNode(Opcodes.ALOAD, 0))
        var slot = 1
        for (t in Type.getArgumentTypes(desc)) {
            ctor.instructions.add(VarInsnNode(t.getOpcode(Opcodes.ILOAD), slot))
            slot += t.size
        }
        ctor.instructions.add(MethodInsnNode(Opcodes.INVOKESPECIAL, parent, "<init>", desc, false))
        ctor.instructions.add(InsnNode(Opcodes.RETURN))
        ctor.maxLocals = slot
        ctor.maxStack = slot
        node.methods.add(ctor)
        classes[cls] = ClassWriter(0).also { node.accept(it) }.toByteArray()
    }

    /**
     * dex2jar wrote these sites as `NEW ctorOwner … INVOKESPECIAL ctorOwner.<init>`. Match them in order
     * per constructor owner: [list] has every construction of the method in order, ordinary ones too, so the
     * k-th NEW is the k-th site when the counts agree (otherwise the method is left alone). Shortened ones
     * are pointed at the real class.
     */
    private fun patchMethod(m: MethodNode, list: List<Site>): Boolean {
        var changed = false
        for ((ctorOwner, group) in list.groupBy { it.ctorOwner }) {
            val news = m.instructions.toArray().filterIsInstance<TypeInsnNode>().filter { it.opcode == Opcodes.NEW && it.desc == ctorOwner }
            if (news.size != group.size) continue
            for ((n, site) in news.zip(group)) {
                if (site.real == ctorOwner) continue // an ordinary construction: leave it
                val init = findInit(n, site) ?: continue
                n.desc = site.real
                init.owner = site.real
                changed = true
            }
        }
        return changed
    }

    /** The INVOKESPECIAL <init> that initializes the object [n] creates (nesting of other NEWs counted). */
    private fun findInit(n: TypeInsnNode, site: Site): MethodInsnNode? {
        var depth = 0
        var i = n.next
        while (i != null) {
            if (i is TypeInsnNode && i.opcode == Opcodes.NEW) depth++
            if (i is MethodInsnNode && i.opcode == Opcodes.INVOKESPECIAL && i.name == "<init>") {
                if (depth == 0) return i.takeIf { it.owner == site.ctorOwner && it.desc == site.desc }
                depth--
            }
            i = i.next
        }
        return null
    }
}
