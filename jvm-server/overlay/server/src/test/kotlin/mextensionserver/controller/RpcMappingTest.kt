package mextensionserver.controller

import com.fasterxml.jackson.databind.JsonNode
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

/** The translation between the core's SDK calls and the extension server's own format (J3.2, rpc.call). */
class RpcMappingTest {
    private fun json(text: String): JsonNode = JsonResponses.mapper.readTree(text)

    private fun call(
        method: String,
        args: String,
    ): RpcMapping.Call =
        assertTrue(RpcMapping.plan(method, json(args)) is RpcMapping.Call).let {
            RpcMapping.plan(method, json(args)) as RpcMapping.Call
        }

    @Test
    fun `popular and latest map to the extension methods with the page`() {
        val popular = call("getPopular", "[3]")
        assertEquals("getPopularManga", popular.extensionMethod)
        assertEquals(3, popular.page)
        val latest = call("getLatest", "[1]")
        assertEquals("getLatestManga", latest.extensionMethod)
        assertEquals(1, latest.page)
    }

    @Test
    fun `a page of manga becomes items and hasNext in the SDK shape`() {
        val out =
            call("getPopular", "[1]").convert(
                json(
                    """{"mangas":[{"url":"/m/1","title":"One","artist":"A","author":"B","description":"D","genre":"Action, Drama,, ","status":1,"thumbnail_url":"https://img.example.invalid/1.jpg","initialized":true}],"hasNextPage":true}""",
                ),
            )
        assertEquals(true, out["hasNext"].asBoolean())
        val m = out["items"][0]
        assertEquals("/m/1", m["key"].asText())
        assertEquals("One", m["title"].asText())
        assertEquals("https://img.example.invalid/1.jpg", m["coverUrl"].asText())
        assertEquals("A", m["artist"].asText())
        assertEquals("B", m["author"].asText())
        assertEquals("D", m["description"].asText())
        assertEquals("ongoing", m["status"].asText())
        assertEquals(listOf("Action", "Drama"), m["genres"].map { it.asText() })
        assertTrue(!m.has("thumbnail_url") && !m.has("url"))
    }

    @Test
    fun `search carries the query and ignores filters in this version`() {
        val c = call("search", """[2,"one piece",{"genre":{"include":["x"]}}]""")
        assertEquals("getSearchManga", c.extensionMethod)
        assertEquals(2, c.page)
        assertEquals("one piece", c.search)
    }

    @Test
    fun `getFilters is answered locally with an empty list`() {
        val plan = RpcMapping.plan("getFilters", json("[]"))
        assertTrue(plan is RpcMapping.Local)
        assertEquals("[]", (plan as RpcMapping.Local).value.toString())
    }

    @Test
    fun `details sends the series in the extension format and converts the answer`() {
        val c =
            call(
                "getMangaDetails",
                """[{"key":"/m/1","title":"One","coverUrl":"https://img.example.invalid/1.jpg","author":"B","artist":"A","description":"D","status":"completed","genres":["Action","Drama"]}]""",
            )
        assertEquals("getDetailsManga", c.extensionMethod)
        val d = c.mangaData!!
        assertEquals("/m/1", d.url)
        assertEquals("One", d.title)
        assertEquals("Action, Drama", d.genre)
        assertEquals(2, d.status)
        assertEquals("https://img.example.invalid/1.jpg", d.thumbnail_url)
        val out =
            c.convert(
                json(
                    """{"url":"/m/1","title":"One!","artist":null,"author":null,"description":null,"genre":null,"status":0,"thumbnail_url":null,"initialized":true}""",
                ),
            )
        assertEquals("One!", out["title"].asText())
        assertEquals("unknown", out["status"].asText())
        assertTrue(!out.has("genres") && !out.has("coverUrl"))
    }

    @Test
    fun `chapters round trip the key and map number and date only when they mean something`() {
        val c = call("getChapters", """[{"key":"/m/1","title":"One"}]""")
        assertEquals("getChapterList", c.extensionMethod)
        assertEquals("/m/1", c.mangaData!!.url)
        val out =
            c.convert(
                json(
                    """[{"url":"/c/1","name":"Ch 1","date_upload":1700000000000,"chapter_number":1.5,"scanlator":"G"},{"url":"/c/2","name":"Ch 2","date_upload":0,"chapter_number":-1.0,"scanlator":null}]""",
                ),
            )
        assertEquals("/c/1", out[0]["key"].asText())
        assertEquals(1.5, out[0]["number"].asDouble())
        assertEquals(1700000000000L, out[0]["uploadedAt"].asLong())
        assertEquals("G", out[0]["scanlator"].asText())
        assertTrue(!out[1].has("number") && !out[1].has("uploadedAt") && !out[1].has("scanlator"))
    }

    @Test
    fun `pages send the chapter and convert to url, imageUrl and headers`() {
        val c = call("getPages", """[{"key":"/c/1","name":"Ch 1","number":1,"uploadedAt":5}]""")
        assertEquals("getPageList", c.extensionMethod)
        assertEquals("/c/1", c.chapterData!!.url)
        assertEquals(5L, c.chapterData!!.date_upload)
        val out =
            c.convert(
                json(
                    """[{"index":0,"url":"https://a.example.invalid/p1","imageUrl":"https://i.example.invalid/1.jpg","headers":{"Referer":"https://a.example.invalid/"}},{"index":1,"url":"","imageUrl":"https://i.example.invalid/2.jpg"},{"index":2,"url":"","imageUrl":null}]""",
                ),
            )
        assertEquals(2, out.size()) // a page with no address at all is dropped
        assertEquals("https://a.example.invalid/p1", out[0]["url"].asText())
        assertEquals("https://i.example.invalid/1.jpg", out[0]["imageUrl"].asText())
        assertEquals("https://a.example.invalid/", out[0]["headers"]["Referer"].asText())
        assertEquals("https://i.example.invalid/2.jpg", out[1]["url"].asText()) // url falls back to the image address
    }

    @Test
    fun `urls for sharing pass through as strings`() {
        assertEquals("getMangaUrl", call("getMangaUrl", """[{"key":"/m/1","title":"One"}]""").extensionMethod)
        assertEquals("getChapterUrl", call("getChapterUrl", """[{"key":"/c/1","name":"Ch 1"}]""").extensionMethod)
        assertEquals(
            "https://x.example.invalid/m/1",
            call("getMangaUrl", """[{"key":"/m/1","title":"One"}]""").convert(json("\"https://x.example.invalid/m/1\"")).asText(),
        )
    }

    @Test
    fun `fetchImage carries the address and headers and converts to file and mime`() {
        val c = call("fetchImage", """[{"url":"https://img.example.invalid/p1.jpg","headers":{"Referer":"https://a.example.invalid/"}}]""")
        assertEquals("fetchImage", c.extensionMethod)
        assertEquals("https://img.example.invalid/p1.jpg", c.imageUrl)
        assertEquals(mapOf("Referer" to "https://a.example.invalid/"), c.imageHeaders)
        val out = c.convert(json("""{"file":"img-1.bin","mime":"image/jpeg"}"""))
        assertEquals("img-1.bin", out["file"].asText())
        assertEquals("image/jpeg", out["mime"].asText())
        assertEquals(emptyMap(), call("fetchImage", """[{"url":"http://img.example.invalid/p1.jpg"}]""").imageHeaders)
    }

    @Test
    fun `fetchImage refuses bad arguments and an answer that names a path`() {
        assertFailsWith<RpcMapping.BadArguments> { RpcMapping.plan("fetchImage", json("[]")) }
        assertFailsWith<RpcMapping.BadArguments> { RpcMapping.plan("fetchImage", json("""[{"headers":{}}]""")) }
        assertFailsWith<RpcMapping.BadArguments> { RpcMapping.plan("fetchImage", json("""[{"url":"file:///etc/passwd"}]""")) }
        assertFailsWith<RpcMapping.BadArguments> { RpcMapping.plan("fetchImage", json("""[{"url":"ftp://x.example.invalid/a"}]""")) }
        assertFailsWith<RpcMapping.BadArguments> {
            RpcMapping.plan("fetchImage", json("""[{"url":"https://x.example.invalid/a","headers":{"A":1}}]"""))
        }
        val c = call("fetchImage", """[{"url":"https://x.example.invalid/a"}]""")
        assertFailsWith<RpcMapping.BadResult> { c.convert(json("""{"file":"../x","mime":"image/png"}""")) }
        assertFailsWith<RpcMapping.BadResult> { c.convert(json("""{"file":"a.bin"}""")) }
    }

    @Test
    fun `an address of the server's own image proxy is never passed on`() {
        val proxy = "http://127.0.0.1:41234/image/abcdef"
        assertFailsWith<RpcMapping.BadResult> {
            call(
                "getPopular",
                "[1]",
            ).convert(json("""{"mangas":[{"url":"/m","title":"T","thumbnail_url":"$proxy"}],"hasNextPage":false}"""))
        }
        assertFailsWith<RpcMapping.BadResult> {
            call("getPages", """[{"key":"/c","name":"C"}]""").convert(json("""[{"index":0,"url":"/p","imageUrl":"$proxy"}]"""))
        }
        assertFailsWith<RpcMapping.BadResult> {
            call(
                "getPages",
                """[{"key":"/c","name":"C"}]""",
            ).convert(json("""[{"index":0,"url":"http://localhost:9/image/x","imageUrl":null}]"""))
        }
        // an ordinary address that merely contains the word is fine
        val ok =
            call(
                "getPopular",
                "[1]",
            ).convert(
                json(
                    """{"mangas":[{"url":"/m","title":"T","thumbnail_url":"https://cdn.example.invalid/image/cover.jpg"}],"hasNextPage":false}""",
                ),
            )
        assertEquals("https://cdn.example.invalid/image/cover.jpg", ok["items"][0]["coverUrl"].asText())
    }

    @Test
    fun `methods this version does not map are unsupported`() {
        for (m in listOf("getImageUrl", "settings", "getNovelChapter", "frobnicate")) {
            assertFailsWith<RpcMapping.UnsupportedMethod>(m) { RpcMapping.plan(m, json("[]")) }
        }
    }

    @Test
    fun `bad arguments are rejected before anything runs`() {
        assertFailsWith<RpcMapping.BadArguments> { RpcMapping.plan("getPopular", json("[]")) }
        assertFailsWith<RpcMapping.BadArguments> { RpcMapping.plan("getPopular", json("""["x"]""")) }
        assertFailsWith<RpcMapping.BadArguments> { RpcMapping.plan("getPopular", json("{}")) }
        assertFailsWith<RpcMapping.BadArguments> { RpcMapping.plan("getMangaDetails", json("""[{"title":"no key"}]""")) }
        assertFailsWith<RpcMapping.BadArguments> { RpcMapping.plan("getPages", json("""[{"name":"no key"}]""")) }
        assertFailsWith<RpcMapping.BadArguments> { RpcMapping.plan("search", json("[1]")) }
    }

    @Test
    fun `status numbers map both ways`() {
        val names = listOf("unknown", "ongoing", "completed", "licensed", "publishingFinished", "cancelled", "hiatus")
        for ((n, name) in names.withIndex()) {
            val out = call("getPopular", "[1]").convert(json("""{"mangas":[{"url":"/m","title":"T","status":$n}],"hasNextPage":false}"""))
            assertEquals(name, out["items"][0]["status"].asText())
        }
        val out = call("getPopular", "[1]").convert(json("""{"mangas":[{"url":"/m","title":"T","status":99}],"hasNextPage":false}"""))
        assertEquals("unknown", out["items"][0]["status"].asText())
        assertEquals(6, call("getMangaDetails", """[{"key":"/m","title":"T","status":"hiatus"}]""").mangaData!!.status)
    }

    @Test
    fun `output is cut down to what the schemas allow`() {
        val long = "x".repeat(10_050)
        val many = (1..600).joinToString(",") { """{"url":"/m/$it","title":"T$it"}""" }
        val out = call("getPopular", "[1]").convert(json("""{"mangas":[$many],"hasNextPage":true}"""))
        assertEquals(500, out["items"].size())
        val d =
            call(
                "getPopular",
                "[1]",
            ).convert(
                json(
                    """{"mangas":[{"url":"/m","title":"T","author":"${"a".repeat(
                        300,
                    )}","description":"$long","genre":"${(1..150).joinToString(",") { "g$it" }}"}],"hasNextPage":false}""",
                ),
            )
        val m = d["items"][0]
        assertEquals(10_000, m["description"].asText().length)
        assertEquals(200, m["author"].asText().length)
        assertEquals(100, m["genres"].size())
    }

    @Test
    fun `an empty title falls back to the key so the row is still usable`() {
        val out = call("getPopular", "[1]").convert(json("""{"mangas":[{"url":"/m/9","title":""}],"hasNextPage":false}"""))
        assertEquals("/m/9", out["items"][0]["title"].asText())
    }

    @Test
    fun `an answer of the wrong shape is a bad result, not a crash later`() {
        assertFailsWith<RpcMapping.BadResult> { call("getPopular", "[1]").convert(json("""{"nope":1}""")) }
        assertFailsWith<RpcMapping.BadResult> { call("getChapters", """[{"key":"/m","title":"T"}]""").convert(json("""{"nope":1}""")) }
    }
}
