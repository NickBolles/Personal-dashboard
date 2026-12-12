#!/usr/bin/env bash
# Emulator smoke test for the release APK: the path a new user takes.
# Icon (unpaired) -> native pairing -> pair through a QR link -> hand-off to the web app,
# then open it again from the icon, warm and cold. Fails on any crash of the app.
# Usage: run-smoke.sh <apk> <out-dir> [mapping.txt]
set -u
APK=$1; OUT=$2; MAPPING=${3:-}
PKG=com.nickbolles.jarvis
LAUNCHER=$PKG/.web.TwaLauncherActivity
mkdir -p "$OUT"
FAILURES=()

step() {
  local name=$1
  echo "::group::$name"
  if [ -n "${2:-}" ]; then
    # The emulator is slow: give the expected window up to a minute to come to the front.
    local focus=""
    for _ in $(seq 30); do
      focus=$(adb shell dumpsys window | grep -m1 mCurrentFocus)
      echo "$focus" | grep -q "$2" && break
      echo "$focus" | grep -q "Not Responding" && adb shell am broadcast -a android.intent.action.CLOSE_SYSTEM_DIALOGS > /dev/null
      sleep 2
    done
    echo "in front: $focus"
    echo "$focus" | grep -q "$2" || FAILURES+=("$name: expected $2 in front, got: $focus")
  fi
  adb shell dumpsys activity activities | grep -E "Hist #|ResumedActivity" | head -20 || true
  echo "app process: $(adb shell pidof $PKG || echo 'not running')"
  echo "::endgroup::"
  adb exec-out screencap -p > "$OUT/$(echo "$name" | tr ' ,()' '____').png" || true
}

# A fresh emulator's own launcher sometimes stops responding while it settles; its dialog would
# take focus from the app. Crashes are read from logcat, so error dialogs aren't needed.
adb shell settings put global hide_error_dialogs 1 || true
adb install -r "$APK" || exit 1
adb shell pm grant $PKG android.permission.POST_NOTIFICATIONS || true
adb logcat -c

adb shell am start -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -n $LAUNCHER
sleep 5; step "1 first launch, unpaired" com.nickbolles.jarvis/com.nickbolles.jarvis.MainActivity

# What the pairing screen does after a scan, with the first-run hand-off flag MainActivity got from the launcher.
adb shell am force-stop $PKG; sleep 1
adb shell "am start -n $PKG/.MainActivity -a android.intent.action.VIEW -d 'jarvis://pair?server=http://10.0.2.2:8787&code=123456' --ez com.nickbolles.jarvis.extra.SETUP true"
sleep 10; step "2 after pairing and hand-off" com.android.chrome

adb shell input keyevent KEYCODE_HOME; sleep 2
adb shell am start -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -n $LAUNCHER
sleep 5; step "3 open again from the icon" com.android.chrome

adb shell am force-stop $PKG; sleep 1
adb shell am start -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -n $LAUNCHER
sleep 5; step "4 cold start, paired" com.android.chrome

adb logcat -d -v threadtime > "$OUT/logcat.txt"
grep -E "AndroidRuntime|$PKG|androidbrowserhelper|TwaLauncher|LauncherActivity|AtlasPush|chromium|cr_" "$OUT/logcat.txt" | grep -vE "GoogleApiManager|Finsky" | tail -300 > "$OUT/logcat-app.txt"
echo "::group::app log"; cat "$OUT/logcat-app.txt"; echo "::endgroup::"

if grep -q "API disabled" "$OUT/logcat.txt"; then FAILURES+=("Push registration: Firebase refused the call (API disabled)"); fi

crash=""
if grep -q "Process: $PKG" "$OUT/logcat.txt"; then crash=$(grep " AndroidRuntime" "$OUT/logcat.txt" | sed -E 's/^.* AndroidRuntime: //'); fi
if [ -n "$crash" ]; then
  echo "$crash" > "$OUT/crash.txt"
  retrace=$(ls "$ANDROID_HOME"/cmdline-tools/*/bin/retrace 2>/dev/null | head -1)
  if [ -n "$MAPPING" ] && [ -n "$retrace" ]; then
    "$retrace" "$MAPPING" "$OUT/crash.txt" > "$OUT/crash-retraced.txt" 2>&1 || true
    echo "::error::The app crashed (retraced):"; cat "$OUT/crash-retraced.txt"
  else
    echo "::error::The app crashed:"; cat "$OUT/crash.txt"
  fi
  exit 1
fi
echo "No crash of $PKG."
if [ ${#FAILURES[@]} -gt 0 ]; then
  for f in "${FAILURES[@]}"; do echo "::error::$f"; done
  exit 1
fi
echo "Smoke test passed."
