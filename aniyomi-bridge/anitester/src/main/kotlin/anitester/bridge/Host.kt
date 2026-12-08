package anitester.bridge

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.put
import java.io.IOException
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import java.util.concurrent.atomic.AtomicInteger

/**
 * Requests from the bridge to Lumina (the host), for things only the app can do, like showing a browser
 * window to pass a Cloudflare check. Sent on stdout as {"host":n,"op":...,"args":{...}}; Lumina answers on
 * stdin with {"host":n,"ok":true,"result":...} or {"host":n,"ok":false,"error":"..."}.
 */
object Host {
    private val seq = AtomicInteger(1)
    private val pending = ConcurrentHashMap<Int, CompletableFuture<JsonElement>>()

    /** Set by main(): writes one protocol line. Null when not running under Lumina. */
    @Volatile
    var send: ((JsonObject) -> Unit)? = null

    fun ask(op: String, args: JsonObject, timeoutMs: Long): JsonElement {
        val out = send ?: throw IOException("No host to ask for $op")
        val n = seq.getAndIncrement()
        val f = CompletableFuture<JsonElement>()
        pending[n] = f
        try {
            out(
                buildJsonObject {
                    put("host", n)
                    put("op", op)
                    put("args", args)
                },
            )
            return f.get(timeoutMs, TimeUnit.MILLISECONDS)
        } catch (e: TimeoutException) {
            throw IOException("Lumina didn't answer $op in time")
        } catch (e: ExecutionException) {
            throw IOException(e.cause?.message ?: "Lumina couldn't do $op", e.cause)
        } finally {
            pending.remove(n)
        }
    }

    fun answer(msg: JsonObject) {
        val n = (msg["host"] as? JsonPrimitive)?.intOrNull ?: return
        val f = pending[n] ?: return
        if ((msg["ok"] as? JsonPrimitive)?.contentOrNull == "true") {
            f.complete(msg["result"] ?: JsonPrimitive(""))
        } else {
            f.completeExceptionally(IOException((msg["error"] as? JsonPrimitive)?.contentOrNull ?: "Lumina couldn't do it"))
        }
    }
}
