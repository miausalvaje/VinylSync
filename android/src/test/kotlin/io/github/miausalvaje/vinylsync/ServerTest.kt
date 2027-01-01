package io.github.miausalvaje.vinylsync

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ServerTest {
    @Test fun `accepts what people type`() {
        for (typed in listOf("vinyl.example.com", " https://Vinyl.example.com/ ", "https://vinyl.example.com:443/login?x=1#a"))
            assertEquals("https://vinyl.example.com", normalizeServer(typed))
        assertEquals("https://192.168.1.5:8443", normalizeServer("192.168.1.5:8443"))
    }

    @Test fun `rejects anything that is not https`() {
        for (typed in listOf("", "http://vinyl.example.com", "file:///etc/hosts", "javascript:alert(1)", "https://", "two words"))
            assertNull(typed, normalizeServer(typed))
    }

    @Test fun `does not confuse similar hosts`() {
        assertEquals("https://vinyl.example.com.evil.org", originOf("https://vinyl.example.com.evil.org/"))
        assertNull(originOf("https://vinyl.example.com@evil.org/"))
    }
}
