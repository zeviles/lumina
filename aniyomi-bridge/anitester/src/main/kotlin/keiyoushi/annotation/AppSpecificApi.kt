package keiyoushi.annotation

// Markers that newer extension libraries put on APIs only some host apps provide (Animiru, Anikku).
// The bridge provides those APIs too, so extensions built against them load and run here.
@RequiresOptIn(level = RequiresOptIn.Level.WARNING)
@Retention(AnnotationRetention.BINARY)
annotation class AnimiruOnly

@RequiresOptIn(level = RequiresOptIn.Level.WARNING)
@Retention(AnnotationRetention.BINARY)
annotation class AnikkuOnly
