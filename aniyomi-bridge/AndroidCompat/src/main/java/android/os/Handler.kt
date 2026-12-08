package android.os

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.util.concurrent.ConcurrentHashMap

// Lumina: runnables run on a background pool (the bridge has no UI thread); delayed ones can be removed again.
@Suppress("UNUSED_PARAMETER", "TooManyFunctions")
open class Handler(val looper: Looper) {
    private var callback: Callback? = null

    constructor(handler: Handler) : this(handler.looper)
    constructor() : this(Looper())
    constructor(callback: Callback?) : this(Looper()) { this.callback = callback }
    constructor(looper: Looper, callback: Callback?) : this(looper) { this.callback = callback }

    interface Callback {
        fun handleMessage(message: Message): Boolean = true
    }

    private val jobs = ConcurrentHashMap<Runnable, MutableSet<Job>>()

    private fun schedule(runnable: Runnable, delayMs: Long): Boolean {
        val set = jobs.computeIfAbsent(runnable) { ConcurrentHashMap.newKeySet() }
        lateinit var job: Job
        job = CoroutineScope(Dispatchers.IO).launch {
            if (delayMs > 0) delay(delayMs)
            try {
                runnable.run()
            } catch (e: Throwable) {
                // Android would crash the app here; report it and carry on.
                System.err.println("Handler task failed: " + e)
                e.printStackTrace()
            } finally {
                set.remove(job)
            }
        }
        set.add(job)
        return true
    }

    fun post(runnable: Runnable): Boolean = schedule(runnable, 0)

    fun postDelayed(runnable: Runnable, delayMillis: Long): Boolean = schedule(runnable, delayMillis)

    fun postDelayed(runnable: Runnable, token: Any?, delayMillis: Long): Boolean = schedule(runnable, delayMillis)

    fun postAtTime(runnable: Runnable, uptimeMillis: Long): Boolean =
        schedule(runnable, uptimeMillis - SystemClock.uptimeMillis())

    fun postAtFrontOfQueue(runnable: Runnable): Boolean = schedule(runnable, 0)

    fun removeCallbacks(runnable: Runnable) {
        jobs.remove(runnable)?.forEach { it.cancel() }
    }

    fun removeCallbacks(runnable: Runnable, token: Any?) = removeCallbacks(runnable)

    fun removeCallbacksAndMessages(token: Any?) {
        jobs.values.forEach { set -> set.forEach { it.cancel() } }
        jobs.clear()
    }

    fun hasCallbacks(runnable: Runnable): Boolean = jobs[runnable]?.isNotEmpty() == true

    fun sendMessage(msg: Message): Boolean = sendMessageDelayed(msg, 0)

    fun sendMessageDelayed(msg: Message, delayMillis: Long): Boolean =
        schedule(Runnable { dispatchMessage(msg) }, delayMillis)

    fun sendEmptyMessage(what: Int): Boolean = sendMessage(Message().also { it.what = what })

    fun sendEmptyMessageDelayed(what: Int, delayMillis: Long): Boolean =
        sendMessageDelayed(Message().also { it.what = what }, delayMillis)

    fun obtainMessage(): Message = Message()

    fun obtainMessage(what: Int): Message = Message().also { it.what = what }

    fun obtainMessage(what: Int, obj: Any?): Message = Message().also {
        it.what = what
        it.obj = obj
    }

    fun dispatchMessage(msg: Message) {
        if (callback?.handleMessage(msg) == true) return
        handleMessage(msg)
    }

    open fun handleMessage(message: Message) {}

    companion object {
        @JvmStatic
        fun createAsync(looper: Looper): Handler = Handler(looper)
    }
}
