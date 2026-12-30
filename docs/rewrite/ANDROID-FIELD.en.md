# Android physical-device acceptance for the Astering 3.0 private candidate

[简体中文](ANDROID-FIELD.zh-CN.md)

The [offline recorder](../../tools/rewrite/field_android/README.md) can generate a form for the installed build. The material references below apply to 3fbcffdfa973. Generate a separate record with the new commit and digests for a different candidate. Export a JSON copy before closing the page. Enter observations made on the physical phone only.

This guide applies to runtime commit `3fbcffdfa97301c765828bbb58cffb6629fe6a5b` and Android client `2.7.1-aster.78`. E037 and E146 are pending. Use an authorized Android phone and an isolated Astering instance. Start with an ARM64 Android 14 or 15 phone with a working system WebView to match the initial device plan. Record which Android and WebView versions, form factors and navigation modes you actually checked.

## What you need

| Item | How to identify it |
| --- | --- |
| Private kit | `Astering-3-private-kit-3fbcffdfa973.zip`, SHA-256 `0440d8b498d35d2bc9391d89a72983db642efc0c7c9b0a4b13c0e3b76c296dd3`. |
| Linux amd64 runtime | `Astering-v3.0.0-dev-linux-amd64-3fbcffdfa973.tar.gz` inside the ZIP, SHA-256 `2da519f4f81ebbf918b43962d42f39048dfdf8380e454598a0e1c10197d961c7`. The extracted `RECORD.json` identifies the full commit above. The `astering` executable has SHA-256 `183df351ffc474e06a12c4b362f9ad6747f1c8e6407ac76253e0439fa14869bf`. |
| APK supplied separately | Obtain `astering-v2.7.1-aster.78-android.apk` through an authorized channel. Package `space.tcymc.astering`, version code `78`, ABI `arm64-v8a`. The retained signed APK has SHA-256 `841f174e472c46254d5788fc34b679cc1ce58a83e2ff748fb0b6fa50c4827b28`. Its v2 signing certificate has SHA-256 `3f4f572855be1b1ea7c7ff994594c3a402725635988aef71849fcdfe78d00f4c`. Match the authorized APK digest before installing. Verify its signature if an offline Android signing verifier is available. |
| Test instance | A Linux host supported by the runtime, a dedicated empty PostgreSQL database and file directory, and two ordinary synthetic accounts A and B. As A, create a synthetic project with a board and at least two tasks. Give B enough access to assign a task only in that project. Create a separate A-only project and task to check access after switching accounts. Prepare a synthetic note and an Arona conversation where you can enter a draft without sending a message. |
| Test network | An HTTPS origin reachable from the phone on the isolated network. The phone must use the hostname covered by the certificate and the system WebView must trust the chain. For notification checks, Android needs an active network for WorkManager. Confirm this by checking that the app's **Sync now** action succeeds. Keep the site within the isolated network and limit access to the resources needed by the test. |

1. Verify the ZIP and runtime checksums. Follow section 2 of the [English operator guide](OPERATOR-GUIDE.en.md) to install into the dedicated empty database. Before initialization and startup, set `ASTERING_SERVICE_PUBLICURL` to the test HTTPS origin with a trailing `/`. Keep the Rust backend on `127.0.0.1:13458` and use the [HTTPS reverse proxy guide](REVERSE-PROXY.en.md) and [Nginx example](REVERSE-PROXY.nginx.conf) to make the HTTPS endpoint available inside the isolated network. Use that site's actual hostname and certificate paths. Keep the example's email, Bark, automation and webhook switches disabled. The `start-local.sh` shortcut is for desktop loopback trials and fixes the public URL to HTTP.
2. From the test network, check `/ready`, `/web-version.json`, the homepage and a task deep link over HTTPS. The version endpoint reports the product version. Use the verified archive and deployed copy of `RECORD.json` to identify the exact runtime commit. Check that the phone resolves the hostname and validates the certificate normally. The signed release WebView cancels TLS errors. A browser exception for a self-signed certificate is insufficient evidence of WebView access.
3. **`setup-apk-https-login`**. Manually install the verified APK on the clean test device. Record the Android version and API level, ABI, WebView provider and full version, keyboard, navigation mode, and the screen shapes and orientations you can test. On first launch, the server field should have only a placeholder. Enter the isolated HTTPS origin manually, confirm that exact origin in the native dialog, and sign in as account A.

## E037　Shell layout, touch and the system keyboard

| ID | Action and expected result |
| --- | --- |
| E037-1 | Open General, Email, Sessions, Models and Storage settings from the account menu. In portrait and landscape, check the header and page top, first-screen content, touch targets, scrolling, horizontal fit and absence of an install banner. Check for a single inset around system bars and cutouts. |
| E037-2 | Open or create a note. Use the system keyboard to enter sample Chinese and English text and select a phrase. With the keyboard open, check that the editor and Save are reachable. Dismiss it and check that the bottom space returns. Rotate to landscape and back while editing. Check that the text and editing position survive. Where applicable, check composition and selection replacement. Save and read back the text in a separate window. |
| E037-3 | Open a synthetic task from its board and check the title and description. With the keyboard dismissed, use Android Back once and check that it returns to the original board and task position. Open the project copy dialog in both orientations. Check its title, options, actions and horizontal fit. Cancel and verify that no copy appeared. |
| E037-4 | Record the cutouts, system bar modes, gesture or three-button navigation, split-screen and folding postures available on the test device. Mark conditions requiring different hardware or system options as pending and preserve the evidence from the conditions you checked. |

## E146　Native settings, notifications and identity

| ID | Action and expected result |
| --- | --- |
| E146-1 | As account A, enter synthetic unsent text in a mobile Arona conversation. Open the account menu from the conversation navigation and then **App settings**. Check for the native panel, selected HTTPS site, `.78` version and **Offline models** entry. Close the panel and menu. The same conversation should be usable and its draft intact, with no message sent. Check that the native entry is absent in an ordinary browser. |
| E146-2 | As A, explicitly enable native **Notifications and reminders** and grant Android notification permission. Use **Sync now** and check **Last successful sync**. Create a single personal reminder for a task A can read. Allow time to synchronize it before it is due and confirm it is cached. Tap the resulting Android notification card and verify the exact task opens. Keep other reminders outside that time window. A batch can open the inbox instead of opening a single task. |
| E146-3 | In a separate browser as B, perform an authorized synthetic action that creates a new unread inbox item for A, such as assigning A a task within the shared project. Confirm that A receives the web inbox item and that the app synchronizes it. With an existing task or Arona draft open as A, tap the Android unread summary. It should open one inbox drawer in the current page. Close it and check that the original page and draft are usable. The app's **Show a local test notification** action can verify local delivery and the inbox tap separately. A real unread summary still needs its own synchronization evidence. |
| E146-4 | Leave another notification from A untapped, then switch to B or sign out. Verify that A's old notification clears and that B is unable to reach A's private project. Open A's private deep link as B to confirm the normal access denial. Record what you observe when switching back to A. If you also check site switching and actual Cookie cleanup, prepare a second isolated HTTPS origin with its own synthetic identity and record the origin and account before and after the switch. |

The E037 and E146 steps above require the website, keyboard and notifications. Additional device coverage can have its own record for microphone permissions, screen-locked capture, local speech recognition, manufacturer battery management, exact alarms or upgrades between formally signed APKs. Use authorized recognition resources if a separate audio test is in scope.

## Results and evidence

| Record | Capture |
| --- | --- |
| Run | A non-sensitive run identifier, date and time zone, tester, physical Android device classification, full candidate commit, runtime archive SHA-256 and executable SHA-256. |
| Client | APK package, version name, version code, APK SHA-256 and signing certificate SHA-256. Record model, Android API and system version, ABI, WebView package and full version, keyboard, screen conditions and navigation mode. |
| Checks | Use the IDs above. Mark each `pass`, `fail` or `pending`, and record the furthest stage reached, actual result and evidence filenames. For notifications, record successful synchronization time and whether the card came from a single task reminder, a real unread summary or the built-in test. |
| Cleanup | Record disabling test notifications, signing out of synthetic accounts and stopping the test instance. Identify any conditions that still need other hardware or on-site review. |

Record the earliest failure. For installation, capture the reason shown by Android. For HTTPS or rendering, record whether native confirmation completed, whether the same site opens in an ordinary browser, and at which step the native error page or blank view appeared. For layout, include the device, orientation, keyboard state and obscured control. For notifications, record the permission state, last successful sync, whether a system card appeared, destination after tapping, and current account. Use `pending` if a prerequisite or observation is missing. Use `fail` for an observed mismatch and include steps to reproduce it. Summarize E037 and E146 separately and keep the evidence for any individual steps that passed.

Capture sequential screenshots or short recordings of first launch, settings, keyboard open and closed, rotation, system Back, notification taps and account switching. To substantiate that the same document remained active, record the before and after screen, draft, cursor or scroll position, and the test proxy's top-level document request count for that interval. If you only have the on-screen observation, report the visible page and draft continuity. Use only synthetic content and redact unrelated notifications, device identifiers, tokens, cookies and passwords. Evidence filenames are enough to identify captures. There is no need to retain raw sign-in payloads.

[Existing browser comparison](ANDROID-BROWSER-PARITY.md) · [Source lab device sign-in and Back procedure](ANDROID-DEVICE.md)
