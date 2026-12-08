package tachiyomi.decoder

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Rect
import java.io.InputStream

/** Lumina: tachiyomi's native image decoder, done with javax.imageio through BitmapFactory. */
class ImageDecoder private constructor(private var bitmap: Bitmap?, val width: Int, val height: Int) {
    fun decode(region: Rect = Rect(0, 0, width, height), sampleSize: Int = 1): Bitmap? {
        val src = bitmap ?: return null
        val r = Rect(region).apply { intersect(0, 0, width, height) }
        if (r.isEmpty) return null
        val part = if (r.left == 0 && r.top == 0 && r.width() == width && r.height() == height) src.copy(Bitmap.Config.ARGB_8888, true)
        else Bitmap.createBitmap(src, r.left, r.top, r.width(), r.height())
        val s = sampleSize.coerceAtLeast(1)
        return if (s == 1) part else Bitmap.createScaledBitmap(part, (r.width() / s).coerceAtLeast(1), (r.height() / s).coerceAtLeast(1), true)
    }

    fun recycle() {
        bitmap = null
    }

    companion object {
        @JvmStatic
        fun newInstance(stream: InputStream, cropBorders: Boolean = false, displayProfile: ByteArray? = null): ImageDecoder? {
            val b = BitmapFactory.decodeStream(stream) ?: return null
            return ImageDecoder(b, b.width, b.height)
        }

        @JvmStatic
        fun findType(bytes: ByteArray): Any? = null
    }
}
