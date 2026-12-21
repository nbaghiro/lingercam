package expo.modules.shuttersound

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.SoundPool
import android.net.Uri
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

// Android has no silent switch: a phone set to silent or vibrate is silenced, so LingerCam's
// shutter plays only when the ringer is on. Where a region requires a shutter sound, the camera
// plays the system's click itself.
class ShutterSoundModule : Module() {
    private var pool: SoundPool? = null
    private var sound = 0

    override fun definition() = ModuleDefinition {
        Name("ShutterSound")

        Function("load") { uri: String ->
            val path = Uri.parse(uri).path
            if (pool == null && path != null) {
                val attributes = AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ASSISTANCE_SONIFICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build()
                val loaded = SoundPool.Builder()
                    .setMaxStreams(2)
                    .setAudioAttributes(attributes)
                    .build()
                sound = loaded.load(path, 1)
                pool = loaded
            }
        }

        Function("play") {
            val context = appContext.reactContext
            val audio = context?.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
            if (audio?.ringerMode == AudioManager.RINGER_MODE_NORMAL) {
                pool?.play(sound, 1f, 1f, 1, 0, 1f)
            }
        }

        OnDestroy {
            pool?.release()
            pool = null
        }
    }
}
