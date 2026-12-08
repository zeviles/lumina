package eu.kanade.tachiyomi.animesource.model

import fi.iki.elonen.NanoHTTPD

/**
 * A small local web server an extension can run, usually to proxy or rewrite a video stream
 * (Animiru API). Extensions subclass it and return it from AnimeHttpSource.createHttpServer().
 */
open class HttpServer : NanoHTTPD(0) {
    val url: String
        get() = "http://localhost:$listeningPort"

    @Volatile
    private var running = false

    fun isRunning(): Boolean = running

    override fun start() {
        try {
            super.start()
            running = true
        } catch (e: Exception) {
            System.err.println("HttpServer: failed to start: ${e.message}")
        }
    }

    override fun stop() {
        super.stop()
        running = false
    }

    companion object {
        const val PLACEHOLDER_URL = "http://localhost:1"
    }
}
