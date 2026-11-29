package mextensionserver.util

import org.objectweb.asm.ClassWriter
import org.objectweb.asm.Opcodes
import java.nio.file.Files
import java.util.zip.ZipEntry
import java.util.zip.ZipFile
import java.util.zip.ZipOutputStream
import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** An extension's own `runBlocking` carries the call of the thread that runs it (N-02): the conversion points it at the host's. */
class BytecodeEditorCoroutineTest {
    private fun extensionClass(): ByteArray {
        val cw = ClassWriter(ClassWriter.COMPUTE_MAXS or ClassWriter.COMPUTE_FRAMES)
        cw.visit(Opcodes.V17, Opcodes.ACC_PUBLIC, "example/Fetcher", null, "java/lang/Object", null)
        val mv = cw.visitMethod(Opcodes.ACC_PUBLIC or Opcodes.ACC_STATIC, "go", "(Lkotlin/jvm/functions/Function2;)Ljava/lang/Object;", null, null)
        mv.visitCode()
        mv.visitInsn(Opcodes.ACONST_NULL)
        mv.visitVarInsn(Opcodes.ALOAD, 0)
        mv.visitInsn(Opcodes.ICONST_1)
        mv.visitInsn(Opcodes.ACONST_NULL)
        mv.visitMethodInsn(
            Opcodes.INVOKESTATIC,
            "kotlinx/coroutines/BuildersKt",
            "runBlocking\$default",
            "(Lkotlin/coroutines/CoroutineContext;Lkotlin/jvm/functions/Function2;ILjava/lang/Object;)Ljava/lang/Object;",
            false,
        )
        mv.visitInsn(Opcodes.ARETURN)
        mv.visitMaxs(0, 0)
        mv.visitEnd()
        cw.visitEnd()
        return cw.toByteArray()
    }

    @Test
    fun `a call to runBlocking in an extension class is redirected to the host's`() {
        val jar = Files.createTempFile("coroutine-", ".jar")
        ZipOutputStream(Files.newOutputStream(jar)).use {
            it.putNextEntry(ZipEntry("example/Fetcher.class"))
            it.write(extensionClass())
            it.closeEntry()
        }
        BytecodeEditor.fixAndroidClasses(jar)
        val bytes = ZipFile(jar.toFile()).use { z -> z.getInputStream(z.getEntry("example/Fetcher.class")).readBytes() }
        val text = String(bytes, Charsets.ISO_8859_1)
        assertTrue(text.contains("mextensionserver/impl/ExtRunBlocking"), "the call goes to the host's runBlocking")
        assertFalse(text.contains("kotlinx/coroutines/BuildersKt"), "and no longer to the library's")
    }
}
