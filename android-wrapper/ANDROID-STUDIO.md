# MPPSC IQ Android Studio project

## What this is
This is the native Android shell for the existing MPPSC IQ web platform. It loads the production web app at:
https://mppsc-iq-telegram-platform-mdri.onrender.com

It does not replace the Render service, change its database, or rewrite the existing web app.

## Open in Android Studio
1. Download and extract the GitHub Actions artifact named `MPPSC-IQ-Android-Studio-Project`.
2. Open Android Studio.
3. Choose **Open** and select the extracted `android` folder (the folder containing `settings.gradle`).
4. Let Gradle sync finish.
5. Select the app configuration and run on an Android emulator or connected phone.

## APK
Download the separate `MPPSC-IQ-Android-APK` artifact to install the debug APK on a test device.

## Important
- The APK is a debug build for testing; it is not a Play Store release.
- Test Telegram login, navigation, back button, and any file/download flows on a real device.
- Do not change production Render settings as part of Android Studio testing.
