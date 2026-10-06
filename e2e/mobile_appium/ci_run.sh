#!/usr/bin/env bash
# Runs inside reactivecircus/android-emulator-runner (the emulator is already booted).
# Installs Appium + UiAutomator2, starts Appium, runs the pytest suite (which starts the throwaway backend).
set -uo pipefail
cd "$(dirname "$0")"

# The emulator runner shell may not see PATH entries added by earlier setup-* steps.
if [ -n "${GITHUB_PATH:-}" ] && [ -f "$GITHUB_PATH" ]; then
  while IFS= read -r p; do PATH="$p:$PATH"; done < "$GITHUB_PATH"
  export PATH
fi

adb wait-for-device
adb shell settings put global window_animation_scale 0
adb shell settings put global transition_animation_scale 0
adb shell settings put global animator_duration_scale 0

npm install -g appium >/dev/null
appium driver install uiautomator2 >/dev/null 2>&1 || true
appium --log-level warn > /tmp/appium.log 2>&1 &

for _ in $(seq 1 60); do
  curl -fs http://127.0.0.1:4723/status >/dev/null && break
  sleep 1
done
curl -fs http://127.0.0.1:4723/status >/dev/null || { echo "Appium did not start"; cat /tmp/appium.log; exit 1; }

python -m pytest
code=$?
cp /tmp/appium.log reports/appium.log 2>/dev/null || true
exit $code
