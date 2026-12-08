package ca.mpreg.imagedecoder

import android.graphics.BitmapFactory
import java.io.Closeable
import java.io.InputStream
import java.nio.ByteBuffer

/**
 * Lumina: the mpreg native image decoder, done with javax.imageio. Frames are RGBA bytes in memory order,
 * as Bitmap.copyPixelsFromBuffer expects for ARGB_8888. Animated images give their first frame.
 */
class ImageDecoder private constructor(private val stream: InputStream) : Closeable {
    private var done = false

    fun isHdr(): Boolean = false

    fun decodeNext(): Frame? {
        if (done) return null
        done = true
        val b = BitmapFactory.decodeStream(stream) ?: return null
        val w = b.width
        val h = b.height
        val argb = IntArray(w * h)
        b.getPixels(argb, 0, w, 0, 0, w, h)
        val buf = ByteBuffer.allocate(w * h * 4)
        for (p in argb) {
            buf.put((p shr 16 and 0xff).toByte())
            buf.put((p shr 8 and 0xff).toByte())
            buf.put((p and 0xff).toByte())
            buf.put((p ushr 24).toByte())
        }
        buf.flip()
        return Frame(w, h, buf)
    }

    override fun close() {
        runCatching { stream.close() }
    }

    class Frame(val width: Int, val height: Int, val image: ByteBuffer) : Closeable {
        val duration: Long get() = 0L

        override fun close() {}
    }

    companion object {
        @JvmStatic
        fun open(stream: InputStream, cropBorders: Boolean = false): ImageDecoder = ImageDecoder(stream)
    }
}
