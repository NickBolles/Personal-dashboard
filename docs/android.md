# Atlas for Android

A native app (Kotlin, Jetpack Compose, Material 3) in `android/`. It is a client of your Atlas server: integrations, ranking, readback checks and Hermes all stay on the server. The app adds native screens, an instant-open cache, widgets, a Quick Settings tile, share-to-Atlas, and notifications. One APK works with any Atlas, because the server address comes from pairing.

**Since 1.0.7x the app opens the Atlas web app** full screen in Chrome (a Trusted Web Activity, `web/TwaLauncherActivity.kt`). Widgets, the Quick Settings tile, launcher shortcuts and notification taps stay native and open the matching web page (`web/WebLinks.kt` maps the old native links, e.g. `jarvis://areas/<id>` → `/areas?item=<id>`, `/search` → Home with search open, capture chips → `/capture?attach=…`). Notifications stay on FCM (channels, **Mark handled**); the web app hides its own push opt-in inside the app (`?source=android` / the `android-app://` referrer, remembered per tab), so nothing arrives twice. The site serves `/.well-known/assetlinks.json` (package + signing-key SHA-256, env `JARVIS_ANDROID_CERT_SHA256`); if Chrome can't verify it, the app still works but shows a URL bar. The web origin is the paired server, or `-PjarvisOrigin` (default `https://jarvis.nickbolles.com`). On a phone that isn't paired yet, opening the app shows the native pairing screen first (pairing registers FCM and asks for the notification permission); once paired it opens the web app.

The native screens below are still in this release behind a hidden **Classic app** launcher shortcut (long-press the icon) as a fallback; pairing (`jarvis://pair`) and Share → Atlas still use them. They go away after a week of use (wrapper plan S5).

## What you can do from the app

- **Home**: Now, suggestions, the household glance (next event, Daily Compass, home status) and Later. The server's attention budget applies: Now ≤ 3, Later today ≤ 5, the next two weeks as "3 of N", and a counted backlog row. Cards show their first two ranking reasons ("Why: …"). Suggestion cards offer **Ask** (opens the capture sheet with a draft and the card's context; nothing runs until you send), **Not now** (hidden until 7:00 tomorrow) and **Less like this**. Swipe a card right to complete (or acknowledge) and left to snooze. ⋮ opens Pin, Open, and **Ask Hermes about this**. Pull to refresh. The last copy shows instantly, also offline, and is labelled when it's saved data.
  Still web-only: the full backlog list, overdue **Review & reschedule**, per-card "Why this?" feedback on actions, and Settings → Home priorities.
- **Ask Hermes about anything**: "Ask Hermes" on Home, any card, Skylight, Home controls, Todos and Daily Compass. Attach chips (**Today, Skylight, Home, Todos, Daily Compass**) make the server attach a fresh snapshot of that source to your question. "Is the garage open, and do I have time before soccer?" with Home + Skylight attached gives Hermes both.
- **Chat**: conversations, live replies, tool activity, inline **approval** buttons (allow once, this conversation, always, deny) and **Stop**.
- **Alerts**: inbox and all, swipe right = handled, left = dismiss, Mark all read. The badge counts unread actionable alerts.
- **Home controls**: exceptions, allowlisted controls with a confirm dialog against live state, success only after Home Assistant reads back the new state, never queued. The health panel shows counts only, and unknown is never 0.
- **Who's signed in decides what shows**: the app reads `/api/auth/me` (cached for offline) and hides tabs and screens the person can't use. A kid's phone gets no Chat tab and no Finance. The server still enforces every call.
- **Hermes or Claude**: when both are set up, Ask shows a Hermes / Claude choice (remembered on the phone). Claude conversations show a Claude tag; conversations someone shared with the household open read-only.
- **Lights, doors and cameras** (Home controls): every door and lock with its state, light switches (success only after Home Assistant reads back), and camera stills loaded on tap and never cached.
- **Search** (More → Search): conversations, todos, devices, calendar, finance items, whatever you can see.
- **Finance** (More → Finance): status, the two labelled totals, the reserve, funds and what needs fixing. **Hide amounts on this phone** replaces every amount with •••••. The check-in itself opens on the web.
- **Skylight** (agenda + chores), **Todos** (complete/snooze), **Daily Compass** (start/continue the check-in, mark complete with readback).
- **Settings**: theme, Material You colors, compact density, **Home layout** (reorder/hide sections, shared with the web), notification status and test, sign out.

### Widgets and shortcuts

| Widget        | Shows                                             | Tap                                               |
| ------------- | ------------------------------------------------- | ------------------------------------------------- |
| Next up       | 1–5 top actions (configurable), alert count       | row opens it; ✓ completes it (server readback)    |
| Home status   | home exceptions, alert count, unreachable sources | opens Home controls                               |
| Ask Hermes    | a capture bar with 🏠 / 📅 shortcuts              | opens Ask Hermes (with Home or Skylight attached) |
| Daily Compass | today's check-in state and your next event        | opens Daily Compass / Skylight                    |

Widgets refresh every 30 minutes, and right after anything you do in the app or any push. Also: a **Quick Settings tile** (Ask Hermes), long-press app shortcuts (Ask Hermes, Alerts, Home controls), and **Share → Atlas** from any app to ask Hermes about a link or text.

## Install

1. One-time signing key: create it once and keep it. Every update must be signed with the same key.

   ```sh
   keytool -genkeypair -keystore jarvis.jks -alias jarvis -keyalg RSA -keysize 2048 -validity 10000
   base64 -w0 jarvis.jks   # macOS: base64 -i jarvis.jks
   ```

   Store `jarvis.jks` and its password in your password manager. Never commit it.

2. GitHub → repo **Settings → Secrets and variables → Actions → Secrets**: `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` (`jarvis`), `ANDROID_KEY_PASSWORD` (the same as the store password unless you set another).
3. **Actions → Android app → Run workflow**, tick **publish a GitHub release**. Open the release on your phone and install the APK. Allow "install unknown apps" for your browser when asked.
4. Open Atlas on the web → **Settings → Phones → Show pairing code**. In the app, tap **Scan pairing code**, or type the server address and code. Codes work once and expire after 10 minutes.

A release dispatch fails before Java/Gradle setup unless all four persistent signing secrets are present. Publishing also requires the persistent-signing output. Only non-release CI may use a throwaway key: fine to try it, but the next build will not install over it. This guard does not prove the key is valid; the actual build and APK signature verification must still pass.

If you use `JARVIS_AUTH_MODE=proxy` (Authelia/Authentik in front), let requests with an `Authorization: Bearer jdv_…` header through to Atlas for `/api/*`. The phone authenticates with its device token, not the proxy session. Pairing itself (`POST /api/devices/pair`) must also be reachable.

## Notifications (Firebase, once, about 5 minutes)

Android only delivers notifications to a closed app through Firebase Cloud Messaging. Atlas talks to FCM directly with no Firebase SDK on the server, and the APK carries no Firebase file: the app gets its Firebase settings from your server after pairing.

1. [console.firebase.google.com](https://console.firebase.google.com) → **Add project** (Analytics not needed).
2. **Add app → Android**, package name `com.nickbolles.jarvis`. Download **google-services.json** and skip the SDK steps.
3. **Project settings → Service accounts → Generate new private key** (a JSON file).
4. Atlas on the web → **Settings → Phones → Phone notifications**: paste both files and save. The service-account key is stored encrypted and never sent to phones. Env alternatives: `JARVIS_FCM_GOOGLE_SERVICES(_FILE)`, `JARVIS_FCM_SERVICE_ACCOUNT(_FILE)`.
5. In the app: **Settings → Send a test**.

Phone notifications follow the same rules as web push: categories, quiet hours (critical alerts bypass them), dedupe and escalation. Channels: Critical home alerts, Hermes needs you, Alerts, Status, Running tasks. Each can be tuned in Android settings. Notifications have **Mark handled** and open the right screen when tapped.

### Live task progress

While an agent works on a task, the phone shows one ongoing card for it: the task title, **Step N of M**, the current step, a segmented bar with the Atlas mark on the current step, and **Open task**. Tapping the card or the button opens that task's chat in the web app (`/areas?item=…&tab=chat&session=R-n`); the native app only draws the card. On Android 16 it is a Live Update, so One UI 8 also shows it in the Now Bar and the status bar chip shows `N/M`; older Android versions get a plain ongoing card with a progress bar.

- **Where the steps come from**: the agent's plan (`steps` on `jarvis_run_start`, `jarvis_run_update` or a `progress` event's `payload.steps`), else the run's pipeline (Build, Checks, Review, Merge, Deploy, Live), else no bar and just the latest progress line.
- **Quiet by design**: the card is on the **Running tasks** channel (low importance) and is sent as a normal-priority silent data message, at most one per run every 10 seconds unless the step or state changes. A run that waits on you is sent at high priority so the card updates promptly; the alert itself still comes through the usual rules.
- **When it ends**: done swaps the card for a dismissible "Done" card with the summary; failed or stopped removes it, since those already alert. A card you swipe away stays away until that run ends. A card nobody updates disappears after 3 hours.
- **Settings → Phones → Live task progress**: Tasks (default, top-level task runs), Tasks and sub-agents, or Off. Live Updates can also be turned off per app in Android's notification settings.

## Security

- Pairing codes are single use, expire in 10 minutes, are stored hashed, and are throttled like passcode login. Only a browser session can mint one.
- The device token is stored hashed on the server and encrypted on the phone (Android Keystore, AES-GCM). It's excluded from backups and device transfer, so a restored phone must pair again.
- Sign a phone out from the app or from **Settings → Phones** on the web. A revoked phone gets "signed out" on its next request.
- HTTPS only, except plain HTTP to `localhost`, `*.local`, `*.lan`, `*.home.arpa` and `10.0.2.2` for trying a home server before it has a certificate. The app warns when it isn't using HTTPS.

## Development

```sh
cd android
./gradlew testDebugUnitTest        # unit, contract, Compose UI tests (Robolectric)
./gradlew verifyRoborazziDebug     # same + compare screenshots with app/src/test/screenshots
./gradlew recordRoborazziDebug     # re-record screenshots after an intended UI change
./gradlew assembleDebug            # app/build/outputs/apk/debug/app-debug.apk
../scripts/android-live-check.sh   # the real client against a real server + mock upstreams (needs npm run build)
```

Needs JDK 21 and the Android SDK with `platforms;android-37.2` (compile) and build tools 37.

How it's tested:

- **Contract**: `test/mobile.test.ts` (server) records real API responses into `contracts/api`. `ContractTest` parses every one into the Kotlin models. If the server drops or retypes a field the app uses, the server test fails until the fixtures (and the app) are updated: `UPDATE_API_FIXTURES=1 npx vitest run test/mobile.test.ts`.
- **Screenshots** (Roborazzi, like the Playwright visual tests): every screen in light and dark, 200% text on a small phone, and all four widgets rendered through RemoteViews. They use the recorded server responses and a pinned clock.
- **Interaction**: Compose UI tests for card actions, confirm-before-control, chat attach chips and pairing input.
- **Network**: SSE parsing of a recorded run stream, reconnect with `Last-Event-ID`, never inferring completion from a closed stream, error mapping.
- **Emulator smoke** (`.github/workflows/android-smoke.yml`, `android/smoke/`): the release (minified) APK on Android 15 and 16 emulators with Chrome. It opens the app from the icon, pairs through a QR link against a fake Atlas that serves the contract fixtures, checks the hand-off to the web app in Chrome, reopens warm and cold, and fails on any app crash (stack trace retraced in the log) or a refused push registration. Robolectric tests never launch Chrome or run the minified build, so this is where launcher crashes show up.
- **Live**: `scripts/android-live-check.sh` pairs, asks about Skylight + Home, streams a run, completes a todo, closes the garage with readback, handles an alert, signs out.

CI (`.github/workflows/android.yml`) runs all but the live check on every change under `android/` or `contracts/api/`, uploads screenshot diffs when one changes, and builds the signed APK. Run it manually with **record screenshots** to commit new baselines.

## Capture from automations (phase 5)

Settings → Phones → **Capture tokens** creates a capture-only token (shown once). HTTP Shortcuts recipe:

```
POST https://<jarvis>/api/capture
Authorization: Bearer jcap_…
Content-Type: application/json

{"text": "{clipboard}", "channel": "shortcut", "clientCaptureId": "{uuid}"}
```

Multipart works too (`files` fields, PNG/JPEG/WebP/GIF ≤ 10 MB, ≤ 4). Tasker: HTTP Request action with the same header. The native app's capture parity (share images to Inbox, QS tile, offline WorkManager queue, `ai_report` push actions) is phase 5b and not built yet.
