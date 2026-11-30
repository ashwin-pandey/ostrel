package mextensionserver.util

import org.objectweb.asm.ClassWriter
import org.objectweb.asm.Opcodes
import kotlin.test.Test
import kotlin.test.assertEquals

/** The runtime's own classes are newer than the bytecode library knows; only their shape is read, so their version is not a reason to refuse. */
class BytecodeEditorHostClassTest {
    private fun classBytes(major: Int): ByteArray {
        val cw = ClassWriter(0)
        cw.visit(Opcodes.V17, Opcodes.ACC_PUBLIC, "example/Host", null, "java/lang/Object", null)
        val mv = cw.visitMethod(Opcodes.ACC_PUBLIC, "<init>", "(I)V", null, null)
        mv.visitCode()
        mv.visitVarInsn(Opcodes.ALOAD, 0)
        mv.visitMethodInsn(Opcodes.INVOKESPECIAL, "java/lang/Object", "<init>", "()V", false)
        mv.visitInsn(Opcodes.RETURN)
        mv.visitMaxs(1, 2)
        mv.visitEnd()
        cw.visitEnd()
        val b = cw.toByteArray()
        b[6] = (major shr 8).toByte()
        b[7] = major.toByte()
        return b
    }

    @Test
    fun `a host class with a newer class file version than the library knows is still read`() {
        for (major in listOf(61, 69, 72, 80)) {
            val constructors = BytecodeEditor.hostClassConstructors(classBytes(major))
            assertEquals(setOf("(I)V"), constructors, "version $major")
        }
    }
}
