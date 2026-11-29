package mextensionserver.controller

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.node.JsonNodeFactory
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** R-01, R-02, I-01: what the jar sends back is bounded, so one big answer never costs everyone the channel. */
class ResultLimitsTest {
    private val f = JsonNodeFactory.instance

    private fun call(
        method: String,
        args: String,
    ) = RpcMapping.plan(method, JsonResponses.mapper.readTree(args)) as RpcMapping.Call

    @Test
    fun `a chapter list is cut at 10000 chapters`() {
        val list = f.arrayNode()
        repeat(15_000) { i -> list.addObject().put("url", "/c/$i").put("name", "Ch $i") }
        val out = call("getChapters", """[{"key":"/m/1","title":"T"}]""").convert(list)
        assertEquals(10_000, out.size())
    }

    @Test
    fun `a page list is cut at 2000 pages`() {
        val list = f.arrayNode()
        repeat(3_000) { i -> list.addObject().put("imageUrl", "https://img.example.invalid/$i.jpg") }
        val out = call("getPages", """[{"key":"/c/1","name":"Ch"}]""").convert(list)
        assertEquals(2_000, out.size())
    }

    @Test
    fun `a chapter number that is not a finite number is left out`() {
        val list = f.arrayNode()
        list.addObject().put("url", "/c/1").put("name", "Ch").put("chapter_number", Double.POSITIVE_INFINITY)
        list.addObject().put("url", "/c/2").put("name", "Ch 2").put("chapter_number", Double.NaN)
        list.addObject().put("url", "/c/3").put("name", "Ch 3").put("chapter_number", 3.5)
        val out: JsonNode = call("getChapters", """[{"key":"/m/1","title":"T"}]""").convert(list)
        assertEquals(null, out[0].get("number"))
        assertEquals(null, out[1].get("number"))
        assertEquals(3.5, out[2]["number"].asDouble())
    }

    @Test
    fun `an image is refused above 12 MB`() {
        assertEquals(12L * 1024 * 1024, ImageFetcher.DEFAULT_MAX_BYTES)
    }

    @Test
    fun `a result frame stays under the host's limit`() {
        assertTrue(BridgeResultLimit.MAX_RESULT_FRAME_BYTES < (1 shl 20))
    }
}
