package mextensionserver.controller

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.node.ArrayNode
import com.fasterxml.jackson.databind.node.JsonNodeFactory
import com.fasterxml.jackson.databind.node.ObjectNode
import mextensionserver.model.ChapterData
import mextensionserver.model.MangaData

/**
 * Translation between the host's SDK calls (`getPopular(page)`, `getMangaDetails(manga)`, ...; positional arguments,
 * SDK shapes) and the extension server's own format. The host validates every answer against fixed schemas, so the
 * output is cut down to what they allow here as well; anything it still rejects is the host's to refuse.
 */
object RpcMapping {
    sealed interface Plan

    /** Run [extensionMethod] with these arguments and pass its answer through [convert]. */
    class Call(
        val extensionMethod: String,
        val page: Int? = null,
        val search: String? = null,
        val mangaData: MangaData? = null,
        val chapterData: ChapterData? = null,
        /** `fetchImage` only: the address to fetch and the headers the caller wants on the request. */
        val imageUrl: String? = null,
        val imageHeaders: Map<String, String> = emptyMap(),
        /** `setPreference` only: the setting and its new value. */
        val preferenceKey: String? = null,
        val preferenceValue: JsonNode? = null,
        val convert: (JsonNode) -> JsonNode,
    ) : Plan

    /** Answered without running the extension. */
    class Local(
        val value: JsonNode,
    ) : Plan

    class UnsupportedMethod(
        message: String,
    ) : Exception(message)

    class BadArguments(
        message: String,
    ) : Exception(message)

    class BadResult(
        message: String,
    ) : Exception(message)

    private val f = JsonNodeFactory.instance
    private const val MAX_ITEMS = 500
    private const val MAX_CHAPTERS = 10_000
    private const val MAX_PAGES = 2_000
    private val statusNames = listOf("unknown", "ongoing", "completed", "licensed", "publishingFinished", "cancelled", "hiatus")

    fun plan(
        method: String,
        args: JsonNode,
    ): Plan {
        if (!args.isArray) throw BadArguments("arguments must be an array")
        return when (method) {
            "getPopular" -> Call("getPopularManga", page = page(args), convert = ::mangaPage)
            "getLatest" -> Call("getLatestManga", page = page(args), convert = ::mangaPage)
            "search" -> {
                val q = args.path(1)
                if (!q.isTextual) throw BadArguments("search needs a query")
                Call("getSearchManga", page = page(args), search = q.asText(), convert = ::mangaPage)
            }
            "getFilters" -> Local(f.arrayNode())
            "getMangaDetails" -> Call("getDetailsManga", mangaData = mangaData(args), convert = ::mangaOne)
            "getChapters" -> Call("getChapterList", mangaData = mangaData(args), convert = ::chapterList)
            "getPages" -> Call("getPageList", chapterData = chapterData(args), convert = ::pageList)
            "getMangaUrl" -> Call("getMangaUrl", mangaData = mangaData(args), convert = ::text)
            "getChapterUrl" -> Call("getChapterUrl", chapterData = chapterData(args), convert = ::text)
            "fetchImage" -> imagePlan(args)
            "settings" -> Call("settings", convert = { it })
            "setPreference" -> {
                val key = args.path(0)
                if (!key.isTextual || key.asText().isEmpty() || key.asText().length > 200) throw BadArguments("setPreference needs a setting key")
                if (args.size() != 2) throw BadArguments("setPreference needs a key and a value")
                Call("setPreference", preferenceKey = key.asText(), preferenceValue = args.path(1), convert = { it })
            }
            else -> throw UnsupportedMethod("method $method is not supported for Android extensions")
        }
    }

    // ---- arguments

    private fun page(args: JsonNode): Int {
        val p = args.path(0)
        if (!p.isIntegralNumber || !p.canConvertToInt() || p.asInt() < 1) throw BadArguments("page must be a positive integer")
        return p.asInt()
    }

    private fun key(node: JsonNode): String {
        if (!node.isObject) throw BadArguments("expected an object")
        val k = node.path("key")
        if (!k.isTextual || k.asText().isEmpty()) throw BadArguments("missing key")
        return k.asText()
    }

    private fun optText(
        node: JsonNode,
        name: String,
    ): String? = node.path(name).takeIf { it.isTextual }?.asText()

    private fun mangaData(args: JsonNode): MangaData {
        val m = args.path(0)
        val url = key(m)
        val genres =
            m
                .path("genres")
                .takeIf { it.isArray }
                ?.mapNotNull { it.takeIf(JsonNode::isTextual)?.asText() }
                ?.joinToString(", ")
        return MangaData(
            url = url,
            title = optText(m, "title"),
            artist = optText(m, "artist"),
            author = optText(m, "author"),
            description = optText(m, "description"),
            genre = genres?.ifEmpty { null },
            status = statusNumber(optText(m, "status")),
            thumbnail_url = optText(m, "coverUrl"),
            initialized = false,
        )
    }

    private fun chapterData(args: JsonNode): ChapterData {
        val c = args.path(0)
        return ChapterData(
            url = key(c),
            name = optText(c, "name"),
            date_upload = c.path("uploadedAt").takeIf { it.isIntegralNumber }?.asLong(),
            chapter_number = c.path("number").takeIf { it.isNumber }?.floatValue(),
            scanlator = optText(c, "scanlator"),
        )
    }

    private fun statusNumber(name: String?): Int = statusNames.indexOf(name).coerceAtLeast(0)

    private fun imagePlan(args: JsonNode): Call {
        val a = args.path(0)
        val url = a.path("url")
        val cleaned = if (url.isTextual) cleanUrl(url.asText()) else ""
        if (!url.isTextual ||
            !Regex("^https?://[^\\s]+$").matches(cleaned) ||
            cleaned.length > 2048
        ) {
            throw BadArguments("url must be an http or https address")
        }
        val headers = LinkedHashMap<String, String>()
        val h = a.path("headers")
        if (!h.isMissingNode && !h.isNull) {
            if (!h.isObject) throw BadArguments("headers must be an object")
            h.fields().forEach { (k, v) ->
                if (!v.isTextual) throw BadArguments("header values must be text")
                headers[k] = cleanHeader(v.asText())
            }
        }
        return Call("fetchImage", imageUrl = cleaned, imageHeaders = headers, convert = ::imageAnswer)
    }

    // ---- answers

    private fun imageAnswer(result: JsonNode): JsonNode {
        val file = result.path("file")
        val mime = result.path("mime")
        if (!file.isTextual ||
            !Regex("^[A-Za-z0-9_.-]{1,64}$").matches(file.asText()) ||
            file.asText().all { it == '.' }
        ) {
            throw BadResult("the image file name is not a plain name")
        }
        if (!mime.isTextual) throw BadResult("the image has no content type")
        return f.objectNode().apply {
            put("file", file.asText())
            put("mime", mime.asText().take(200))
        }
    }

    private fun mangaPage(result: JsonNode): JsonNode {
        val list = result.path("mangas")
        if (!result.isObject || !list.isArray) throw BadResult("expected a page of series")
        val items = f.arrayNode()
        for (m in list.take(MAX_ITEMS)) items.add(manga(m))
        return f.objectNode().apply {
            set<ArrayNode>("items", items)
            put("hasNext", result.path("hasNextPage").asBoolean(false))
        }
    }

    private fun mangaOne(result: JsonNode): JsonNode {
        if (!result.isObject) throw BadResult("expected a series")
        return manga(result)
    }

    private fun manga(m: JsonNode): ObjectNode {
        val url = m.path("url").asText("")
        val out = f.objectNode()
        out.put("key", cut(url, 512))
        out.put("title", cut(m.path("title").asText("").ifEmpty { url }, 500).ifEmpty { "?" })
        text(m, "thumbnail_url")?.let { out.put("coverUrl", cut(checked(cleanUrl(it)), 2048)) }
        text(m, "author")?.let { out.put("author", cut(it, 200)) }
        text(m, "artist")?.let { out.put("artist", cut(it, 200)) }
        text(m, "description")?.let { out.put("description", cut(it, 10_000)) }
        out.put("status", statusNames.getOrElse(m.path("status").asInt(0)) { "unknown" })
        val genres =
            text(m, "genre")
                ?.split(',')
                ?.map { it.trim() }
                ?.filter { it.isNotEmpty() }
                ?.map { cut(it, 100) }
                ?.take(100)
        if (!genres.isNullOrEmpty()) out.set<ArrayNode>("genres", f.arrayNode().also { a -> genres.forEach { a.add(it) } })
        return out
    }

    private fun chapterList(result: JsonNode): JsonNode {
        if (!result.isArray) throw BadResult("expected a list of chapters")
        val out = f.arrayNode()
        for (c in result.take(MAX_CHAPTERS)) {
            val o = f.objectNode()
            o.put("key", cut(c.path("url").asText(""), 512))
            o.put("name", cut(c.path("name").asText(""), 500))
            val number = c.path("chapter_number")
            if (number.isNumber && number.asDouble().isFinite() && number.asDouble() >= 0) o.put("number", number.asDouble())
            text(c, "scanlator")?.let { o.put("scanlator", cut(it, 200)) }
            val date = c.path("date_upload")
            if (date.isIntegralNumber && date.asLong() > 0) o.put("uploadedAt", date.asLong())
            out.add(o)
        }
        return out
    }

    private fun pageList(result: JsonNode): JsonNode {
        if (!result.isArray) throw BadResult("expected a list of pages")
        val out = f.arrayNode()
        for (p in result.take(MAX_PAGES)) {
            val image = text(p, "imageUrl")?.let(::cleanUrl)
            val url = text(p, "url")?.let(::cleanUrl)?.takeIf { it.isNotEmpty() } ?: image ?: continue
            checked(url)
            image?.let { checked(it) }
            val o = f.objectNode()
            o.put("url", cut(url, 2048))
            if (image != null) o.put("imageUrl", cut(image, 2048))
            val headers = p.path("headers")
            if (headers.isObject && headers.size() > 0) {
                val h = f.objectNode()
                headers.fields().forEach { (k, v) -> if (v.isTextual) h.put(cut(k, 100), cut(cleanHeader(v.asText()), 2048)) }
                if (h.size() > 0) o.set<ObjectNode>("headers", h)
            }
            out.add(o)
        }
        return out
    }

    /** The extension server's own image or video proxy: an address on this machine the host could never use. */
    private val ownProxy =
        Regex("^https?://(127\\.\\d+\\.\\d+\\.\\d+|localhost|\\[::1\\])(:\\d+)?/(image|video|youtube)/", RegexOption.IGNORE_CASE)

    private fun checked(url: String): String {
        if (ownProxy.containsMatchIn(url)) throw BadResult("the extension server returned its own proxy address")
        return url
    }

    private fun text(result: JsonNode): JsonNode {
        if (!result.isTextual) throw BadResult("expected an address")
        return f.textNode(cleanUrl(result.asText()))
    }

    private val httpStart = Regex("^https?:[\\\\/]{2}", RegexOption.IGNORE_CASE)

    /**
     * An address as an extension may return it: WordPress-style escaped slashes (`https:\/\/host\/path`) or backslashes
     * stand for slashes in http(s) addresses (the WHATWG rule OkHttp follows), and stray spaces or control characters
     * around it are not part of it. The host accepts only plain addresses. Values that are not http(s) addresses are
     * only trimmed.
     */
    fun cleanUrl(raw: String): String {
        val t = raw.trim { it.isWhitespace() || it.isISOControl() }
        if (!httpStart.containsMatchIn(t)) return t
        return t.replace("\\/", "/").replace('\\', '/')
    }

    /** A header value is changed only when it is an http(s) address (Referer, Origin); any other value is passed as it is. */
    private fun cleanHeader(value: String): String = if (httpStart.containsMatchIn(value.trim { it.isWhitespace() || it.isISOControl() })) cleanUrl(value) else value

    private fun text(
        node: JsonNode,
        name: String,
    ): String? =
        node
            .path(name)
            .takeIf { it.isTextual }
            ?.asText()
            ?.takeIf { it.isNotEmpty() }

    private fun cut(
        s: String,
        max: Int,
    ): String = if (s.length > max) s.substring(0, max) else s
}
