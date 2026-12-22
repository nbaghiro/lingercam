import AudioToolbox
import ExpoModulesCore

// A system sound, not an audio player: iOS mutes system sounds with the silent switch, which is
// what LingerCam's shutter should do, and it never interrupts music that's playing.
public class ShutterSoundModule: Module {
    private var sound: SystemSoundID = 0

    public func definition() -> ModuleDefinition {
        Name("ShutterSound")

        Function("load") { (uri: String) in
            guard self.sound == 0, let url = URL(string: uri) else { return }
            AudioServicesCreateSystemSoundID(url as CFURL, &self.sound)
        }

        // Before iOS 18 the camera's own shutter sound can't be turned off, so it stands in.
        Function("play") {
            guard #available(iOS 18.0, *), self.sound != 0 else { return }
            AudioServicesPlaySystemSound(self.sound)
        }

        OnDestroy {
            if self.sound != 0 { AudioServicesDisposeSystemSoundID(self.sound) }
        }
    }
}
