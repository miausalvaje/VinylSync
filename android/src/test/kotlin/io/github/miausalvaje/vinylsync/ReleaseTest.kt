package io.github.miausalvaje.vinylsync

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.IOException
import java.security.MessageDigest

class ReleaseTest {
    @get:Rule val folder = TemporaryFolder()
    private val app = "io.github.miausalvaje.vinylsync"
    private val content = ByteArray(200_000) { (it % 251).toByte() }
    private val sum = MessageDigest.getInstance("SHA-256").digest(content).joinToString("") { "%02x".format(it) }

    private fun json(pkg: String = app, code: Int = 2, name: String = "1.0.1", size: Int = content.size, sha: String = sum) =
        """{"package":"$pkg","versionCode":$code,"versionName":"$name","size":$size,"sha256":"$sha","notes":"News"}"""

    @Test fun `only a later version is offered`() {
        assertEquals("1.0.1", parseRelease(json(), app, 1)?.name)
        assertNull(parseRelease(json(), app, 2))
        assertNull(parseRelease(json(), app, 3))
    }

    @Test fun `malformed or foreign releases are refused`() {
        val bad = listOf(json(pkg = "other.app"), json(name = "../../evil"), json(sha = "abc"), json(size = 0), "<html>", "{}")
        for (text in bad) assertThrows(text, Exception::class.java) { parseRelease(text, app, 1) }
    }

    @Test fun `the download has to match byte by byte`() {
        val release = parseRelease(json(), app, 1)!!
        val file = folder.newFile()
        copyVerified(content.inputStream(), file, release)
        assertArrayEquals(content, file.readBytes())
        assertThrows(SecurityException::class.java) { copyVerified((content + 1).inputStream(), file, release) }
        assertThrows(SecurityException::class.java) { copyVerified(content.reversedArray().inputStream(), file, release) }
        assertThrows(IOException::class.java) { copyVerified(content.copyOf(1000).inputStream(), file, release) }
    }
}
