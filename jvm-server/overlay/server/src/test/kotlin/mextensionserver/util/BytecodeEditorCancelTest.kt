package mextensionserver.util

import org.objectweb.asm.ClassWriter
import org.objectweb.asm.Opcodes
import java.nio.file.Files
import java.util.concurrent.CancellationException
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import kotlin.test.Test
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

/** The bytecode repair is where a slow conversion spends its time, so it must stop when its call gives up. */
class BytecodeEditorCancelTest {
    private fun tinyClass(): ByteArray {
        val cw = ClassWriter(ClassWriter.COMPUTE_MAXS or ClassWriter.COMPUTE_FRAMES)
        cw.visit(Opcodes.V17, Opcodes.ACC_PUBLIC, "example/Tiny", null, "java/lang/Object", null)
        val mv = cw.visitMethod(Opcodes.ACC_PUBLIC, "<init>", "()V", null, null)
        mv.visitCode()
        mv.visitVarInsn(Opcodes.ALOAD, 0)
        mv.visitMethodInsn(Opcodes.INVOKESPECIAL, "java/lang/Object", "<init>", "()V", false)
        mv.visitInsn(Opcodes.RETURN)
        mv.visitMaxs(0, 0)
        mv.visitEnd()
        cw.visitEnd()
        return cw.toByteArray()
    }

    @Test
    fun `an interrupted conversion stops instead of finishing`() {
        val jar = Files.createTempFile("cancel-", ".jar")
        ZipOutputStream(Files.newOutputStream(jar)).use {
            it.putNextEntry(ZipEntry("example/Tiny.class"))
            it.write(tinyClass())
            it.closeEntry()
        }
        Thread.currentThread().interrupt()
        try {
            assertFailsWith<CancellationException> { BytecodeEditor.fixAndroidClasses(jar) }
            assertTrue(Thread.currentThread().isInterrupted, "the flag stays set for the caller")
        } finally {
            Thread.interrupted()
        }
    }

    @Test
    fun `a conversion that is not interrupted finishes`() {
        val jar = Files.createTempFile("cancel-ok-", ".jar")
        ZipOutputStream(Files.newOutputStream(jar)).use {
            it.putNextEntry(ZipEntry("example/Tiny.class"))
            it.write(tinyClass())
            it.closeEntry()
        }
        BytecodeEditor.fixAndroidClasses(jar)
    }
}
