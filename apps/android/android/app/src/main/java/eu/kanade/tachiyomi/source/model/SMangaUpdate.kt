package eu.kanade.tachiyomi.source.model

/** What one refresh of a series returns: its details and its chapters together. */
@Suppress("UNUSED")
class SMangaUpdate(val manga: SManga, val chapters: List<SChapter>)
