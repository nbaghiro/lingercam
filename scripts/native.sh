set -euo pipefail
[[ "$CI" == true && "$GITHUB_ACTIONS" == true ]]
cd "$GITHUB_WORKSPACE"
if [[ "$1" == build-ios ]]; then
  xcodebuild -version
  [[ "$(uname -m)" == arm64 ]]
  (cd apps/app/ios && pod install && xcodebuild -jobs 3 -workspace LingerCam.xcworkspace -scheme LingerCam \
    -configuration Debug -destination 'generic/platform=iOS Simulator' -derivedDataPath "$RUNNER_TEMP/build" \
    ARCHS=arm64 CODE_SIGN_IDENTITY=- DEVELOPMENT_TEAM= COMPILER_INDEX_STORE_ENABLE=NO -quiet build)
  tar -cf "$RUNNER_TEMP/simulator-app.tar" -C "$RUNNER_TEMP/build/Build/Products/Debug-iphonesimulator" LingerCam.app
  exit 0
fi

curl -fLsS --retry 3 https://github.com/mobile-dev-inc/Maestro/releases/download/cli-2.12.1/maestro.zip -o "$RUNNER_TEMP/maestro.zip"
echo "54dbb0716425626604973cbb374c585ca30272375d9ce15177a1152765ddd9d7  $RUNNER_TEMP/maestro.zip" | shasum -a 256 -c -
unzip -qo "$RUNNER_TEMP/maestro.zip" -d "$RUNNER_TEMP"
echo "$RUNNER_TEMP/maestro/bin" >> "$GITHUB_PATH"

if [[ "$1" == android ]]; then
  echo 'KERNEL=="kvm", GROUP="kvm", MODE="0660", OPTIONS+="static_node=kvm"' | sudo tee /etc/udev/rules.d/99-linger-kvm.rules
  sudo udevadm control --reload-rules
  sudo udevadm trigger --name-match=kvm
  sudo setfacl -m "u:$USER:rw" /dev/kvm
  export PATH="$ANDROID_HOME/emulator:$ANDROID_HOME/platform-tools:$ANDROID_HOME/cmdline-tools/latest/bin:$PATH"
  echo "$ANDROID_HOME/platform-tools" >> "$GITHUB_PATH"
  system="system-images;android-36;google_apis;x86_64"
  sdkmanager "emulator" "platform-tools" "$system"
  export ANDROID_USER_HOME="$RUNNER_TEMP/android"
  export ANDROID_EMULATOR_HOME="$ANDROID_USER_HOME"
  export ANDROID_AVD_HOME="$ANDROID_USER_HOME/avd"
  mkdir -p "$ANDROID_AVD_HOME"
  avd="$ANDROID_AVD_HOME/linger.avd"
  echo no | avdmanager create avd --force --name linger --package "$system" --device pixel_6 --path "$avd"
  test -s "$avd/config.ini"
  if [[ ! -s "$ANDROID_AVD_HOME/linger.ini" ]]; then
    printf 'avd.ini.encoding=UTF-8\npath=%s\ntarget=android-36\n' "$avd" > "$ANDROID_AVD_HOME/linger.ini"
  fi
  emulator -list-avds | grep -x linger
  export ANDROID_SERIAL=emulator-5554
  echo "E2E_ANDROID_DEVICE=$ANDROID_SERIAL" >> "$GITHUB_ENV"
  export CMAKE_BUILD_PARALLEL_LEVEL=2
  (cd apps/app/android && ./gradlew assembleDebug -PreactNativeArchitectures=x86_64 --no-daemon --max-workers=2)
  adb start-server
  df -h "$RUNNER_TEMP"
  emulator -accel-check
  nohup "$ANDROID_HOME/emulator/emulator" -avd linger -port 5554 -no-window -no-snapshot -no-audio -no-boot-anim -no-metrics -gpu swiftshader -cores 2 -memory 3584 -partition-size 6144 -camera-back emulated -camera-front emulated > "$RUNNER_TEMP/emulator.log" 2>&1 </dev/null &
  emulator_pid=$!
  for i in {1..150}; do
    if ! kill -0 "$emulator_pid"; then
      tail -100 "$RUNNER_TEMP/emulator.log"
      exit 1
    fi
    if [[ "$(timeout 5 adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" == 1 ]]; then break; fi
    sleep 2
  done
  adb shell getprop sys.boot_completed | grep 1 || { tail -100 "$RUNNER_TEMP/emulator.log";exit 1; }
  adb shell svc power stayon true
  adb shell input keyevent 82
  docker compose up -d --wait postgres storage mailpit
  docker compose run --rm storage-init
  adb install apps/app/android/app/build/outputs/apk/debug/app-debug.apk
  for name in b-cake b-cup; do
    adb push "brand/photos/$name.jpg" "/sdcard/DCIM/$name.jpg"
    adb shell am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d "file:///sdcard/DCIM/$name.jpg"
  done
elif [[ "$1" == ios ]]; then
  tar -xf "$RUNNER_TEMP/simulator-app.tar" -C "$RUNNER_TEMP"
  runtime=$(xcrun simctl list runtimes -j | jq -er --arg major "$IOS_RUNTIME" '
    [.runtimes[] | select(.isAvailable and (.name | startswith("iOS " + $major + ".")))]
    | max_by(.version | split(".") | map(tonumber)) | .identifier')
  udid=$(xcrun simctl create LingerCam com.apple.CoreSimulator.SimDeviceType.iPhone-16e "$runtime")
  xcodebuild -version
  echo "Using $runtime"
  xcrun simctl boot "$udid"
  xcrun simctl bootstatus "$udid" -b
  xcrun simctl addmedia "$udid" brand/photos/b-cake.jpg brand/photos/b-cup.jpg
  app="$RUNNER_TEMP/LingerCam.app"
  (cd apps/app && EXPO_NO_DOTENV=1 EXPO_PUBLIC_API_URL=http://localhost:8171 pnpm exec expo export:embed \
    --entry-file "$(node -p "require.resolve('expo-router/entry')")" --platform ios --dev true \
    --bundle-output "$app/main.jsbundle" --assets-dest "$app" --max-workers 2)
  plutil -replace EXDevClientEmbeddedBundle -bool YES "$app/Info.plist"
  codesign --force --sign - --preserve-metadata=entitlements "$app"
  xcrun simctl install "$udid" "$app"
  echo "E2E_IOS_EMBEDDED=1" >> "$GITHUB_ENV"
  echo "MAESTRO_OPTS=-Xmx512m -XX:+UseSerialGC -XX:ActiveProcessorCount=2" >> "$GITHUB_ENV"
  echo "MAESTRO_DRIVER_STARTUP_TIMEOUT=240000" >> "$GITHUB_ENV"
  echo "E2E_IOS_APP=$app" >> "$GITHUB_ENV"
  echo "E2E_IOS_DEVICE=$udid" >> "$GITHUB_ENV"
  brew install postgresql@18 mailpit
  export PATH="$(brew --prefix postgresql@18)/bin:$PATH"
  initdb -D "$RUNNER_TEMP/db" -U linger -A trust
  pg_ctl -D "$RUNNER_TEMP/db" -l "$RUNNER_TEMP/postgres.log" -o "-p 8172 -h localhost" -w start
  createdb -h localhost -p 8172 -U linger linger
  nohup mailpit --listen 127.0.0.1:8176 --smtp 127.0.0.1:8177 > "$RUNNER_TEMP/mail.log" 2>&1 </dev/null &
  curl -fsSL --retry 3 https://github.com/rustfs/rustfs/releases/download/1.1.0/rustfs-macos-aarch64-v1.1.0.zip -o "$RUNNER_TEMP/rustfs.zip"
  echo "952482d9a68feab924efd9e42ca6c7eecca3235c53f424a1b97a12c63662efb4  $RUNNER_TEMP/rustfs.zip" | shasum -a 256 -c -
  unzip -qo "$RUNNER_TEMP/rustfs.zip" -d "$RUNNER_TEMP/storage"
  mkdir -p "$RUNNER_TEMP/objects"
  export RUSTFS_ACCESS_KEY=linger RUSTFS_SECRET_KEY=linger-local RUSTFS_CONSOLE_ENABLE=false
  export RUSTFS_CORS_ALLOWED_ORIGINS=http://localhost:8173
  nohup "$RUNNER_TEMP/storage/rustfs" server --address 127.0.0.1:8174 "$RUNNER_TEMP/objects" > "$RUNNER_TEMP/storage.log" 2>&1 </dev/null &
  curl -fsS --retry-connrefused --retry 10 --retry-delay 2 http://localhost:8174/health
  (cd apps/api && node --env-file=../../.env --input-type=module <<'JS'
import { CreateBucketCommand } from "@aws-sdk/client-s3";
import { s3, bucket } from "./src/storage.ts";
await s3.send(new CreateBucketCommand({Bucket:bucket}));
JS
  )
else
  exit 1
fi
