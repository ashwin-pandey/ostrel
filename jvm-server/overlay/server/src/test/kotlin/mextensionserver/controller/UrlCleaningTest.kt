package mextensionserver.controller

import com.fasterxml.jackson.databind.JsonNode
import kotlin.test.Test
import kotlin.test.assertEquals

/** Addresses an extension passes through with JSON-style escaping or stray characters are made plain before they reach the host. */
class UrlCleaningTest {
    private fun json(text: String): JsonNode = JsonResponses.mapper.readTree(text)

    private fun call(
        method: String,
        args: String,
    ) = RpcMapping.plan(method, json(args)) as RpcMapping.Call

    // JSON text for the value  https:\/\/wp.example/path\/file.png  (literal backslashes, as the extension returned it)
    private val escaped = """https:\\/\\/wp.example/path\\/file.png"""
    private val plain = "https://wp.example/path/file.png"

    private fun cover(raw: String): String =
        call("getPopular", "[1]").convert(json("""{"mangas":[{"url":"/m/1","title":"T","thumbnail_url":"$raw"}],"hasNextPage":false}"""))["items"][0]["coverUrl"].asText()

    @Test
    fun `the exact value from the phone becomes a plain address`() {
        assertEquals(plain, cover(escaped))
    }

    @Test
    fun `backslashes, case, spaces and control characters in an http address`() {
        assertEquals("https://a.example/x/y.png", cover("""https:\\\\a.example\\x\\y.png"""))
        assertEquals("HTTP://a.example/x", cover("""HTTP:\\/\\/a.example\\x"""))
        assertEquals(plain, cover("""  $escaped\u000a\u0009 """))
        assertEquals("https://a.example/ok.png", cover("https://a.example/ok.png"))
    }

    @Test
    fun `a value that is not an http address is left alone`() {
        assertEquals("data:image/png;base64,AAAA", cover("data:image/png;base64,AAAA"))
        assertEquals("/relative\\\\path.png", cover("""/relative\\\\path.png"""))
    }

    @Test
    fun `other fields are not touched`() {
        val out =
            call("getPopular", "[1]").convert(
                json("""{"mangas":[{"url":"/m\\/1","title":"A \\/ B","description":"keep \\ this https:\\/\\/x","thumbnail_url":"$escaped"}],"hasNextPage":false}"""),
            )["items"][0]
        assertEquals("/m\\/1", out["key"].asText())
        assertEquals("A \\/ B", out["title"].asText())
        assertEquals("keep \\ this https:\\/\\/x", out["description"].asText())
    }

    @Test
    fun `page urls, image urls and header values that are addresses are cleaned`() {
        val pages =
            call("getPages", """[{"key":"/c/1","name":"Ch"}]""").convert(
                json("""[{"url":"$escaped","imageUrl":"$escaped","headers":{"Referer":"$escaped","User-Agent":"a\\b"}}]"""),
            )[0]
        assertEquals(plain, pages["url"].asText())
        assertEquals(plain, pages["imageUrl"].asText())
        assertEquals(plain, pages["headers"]["Referer"].asText())
        assertEquals("a\\b", pages["headers"]["User-Agent"].asText())
    }

    @Test
    fun `fetchImage addresses and headers, and the series and chapter address answers`() {
        val img = call("fetchImage", """[{"url":"$escaped","headers":{"Referer":"$escaped","X-Other":"v\\w"}}]""")
        assertEquals(plain, img.imageUrl)
        assertEquals(plain, img.imageHeaders["Referer"])
        assertEquals("v\\w", img.imageHeaders["X-Other"])
        assertEquals(plain, call("getMangaUrl", """[{"key":"/m/1","title":"T"}]""").convert(json("\"$escaped\"")).asText())
        assertEquals(plain, call("getChapterUrl", """[{"key":"/c/1","name":"Ch"}]""").convert(json("\"$escaped\"")).asText())
    }
}
