# FinMonitor mobile end-to-end tests (Appium)

Drives the real Android app with Appium (UiAutomator2) against a throwaway backend that the tests start themselves
(own SQLite file, no real email: codes are read from the server log). Results go to
`reports/mobile_e2e_report_latest.xlsx` (Summary, Results, Analysis, Failures), plus a screenshot of each failure.

## One-time setup
1. Install JDK 17, Android Studio (SDK, platform-tools, an emulator), set `ANDROID_HOME`, put `platform-tools` on PATH.
2. `npm i -g appium` then `appium driver install uiautomator2`
3. `pip install -r requirements.txt`
4. Build a release APK (a debug APK loads its code from a dev server, so it cannot run on its own) that talks to
   the test backend. The emulator reaches your PC at `10.0.2.2`:
   ```
   cd mobile
   set EXPO_PUBLIC_API_URL=http://10.0.2.2:8771
   set EXPO_PUBLIC_E2E_ALLOW_HTTP=1
   npx expo prebuild --platform android
   (add android:usesCleartextTraffic="true" to <application> in android/app/src/main/AndroidManifest.xml)
   cd android && gradlew assembleRelease
   ```
   The APK is `mobile/android/app/build/outputs/apk/release/app-release.apk`. CI does exactly this
   (.github/workflows/ci.yml, job mobile-e2e). Never ship this test build: it allows plain http.

## Run
```
adb devices                  (the emulator or phone must be listed)
appium                       (in another terminal; default http://127.0.0.1:4723)
set APP_PATH=C:\...\app-release.apk
cd e2e\mobile_appium
python -m pytest
```
Optional: `APPIUM_URL`, `DEVICE_NAME`, `E2E_API_PORT` (default 8771).
Without an APK or an Appium server every test is reported as SKIPPED with the reason, not as failed.
