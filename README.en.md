<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/public/images/brand/wordmark-dark.svg">
    <img alt="Astering" src="assets/public/images/brand/wordmark.svg" width="300">
  </picture>
</p>

<h1 align="center">Astering 3.6.1</h1>
<p align="center"><b>Self-hosted projects, schedules and field notes with an optional AI assistant</b></p>
<p align="center">
  <a href="README.md">简体中文</a> ·
  <a href="https://github.com/KanameMadoka520/Astering/releases/tag/v3.6.1">Release</a> ·
  <a href="deploy/standalone/README.md">Install</a> ·
  <a href="docs/rewrite/OPERATOR-GUIDE.en.md">Operator guide</a> ·
  <a href="docs/architecture-3.md">Architecture</a> ·
  <a href="https://github.com/KanameMadoka520/Astering/tree/legacy/v2.7.1-aster.81">Legacy 2.7.1-aster.81</a>
</p>

Astering grew out of [Vikunja](https://github.com/go-vikunja/vikunja). It helps individuals and small teams keep the original notes behind a project alongside the tasks, decisions and files that came out of them. Record a site visit, turn the transcript into an action list, then follow each item through to review. You can work without a model or give Arona access to specific tools and projects.

![The workbench combines the next task, a project index and an interactive coastal landscape](docs/screenshots/3.0/workbench.png)

## One original, multiple tasks

Drop a document and a ZIP into Arona, then ask her to attach both to a task and assign it to a teammate. Ordinary files expose their names, types, sizes and conversation attachment IDs to the model by default. People with access to the task can download the same original from the task or **Drive → Project files**.

Use **Temporary** for files you plan to sort later. Check where each upload started, follow its current references, or filter **Unused** by file type. A file can only move to Trash after its last reference is removed.

Select **Wellness → Meal photos in Drive** to browse the images you saved with your meals. Follow a file’s reference back to the entry. Sharing a journal leaves your Drive private. Removing a photo from the entry keeps the saved image in your Drive.

[Drive and project files](docs/drive-library.md#english) · [3.6.1 release and upgrade notes](docs/release-3.6.1.md#english)

## Log a meal from several photos

Select photos together or add more as you go. Arona can estimate a range using a typical portion when weights are missing. Large sets are processed in groups, then combined into one comment for the meal. You can also send several pictures in chat and ask Arona to save them as a single meal.

Switching models on a shared connection updates the recipient’s default and linked profiles. No new invitation or copy of the owner's key is needed.

[Meal photos](docs/wellness.md#english) · [Shared models](docs/ai-connection-sharing.md)

## Share a note and follow the edits

Open a note, choose **Share** below the title and enter an exact username. Give the person **Viewer** or **Editor** access. All notes start private. Sharing includes the existing article, future edits and all saved transcript segments.

- **Write together.** See who is editing and follow their cursors. Changes in separate passages merge automatically. A conflicting replacement keeps your draft and opens a comparison.
- **Dictate independently.** Each editor uses their own speech connection. Saved segments name their contributor. Arona’s private draft becomes visible to others only when you put it in the document.
- **Review changes.** Choose **Activity** to follow contributions and access changes. Team Compass entries show the author, last editor, audience and revision history.

[Guide to shared writing](docs/shared-writing.md#english)

## Use your preferences across devices

In Arona, select **New conversation** or reopen an earlier chat. Each new turn uses your account default when you have not selected a profile for the chat. The built-in default is **Full access**. Use **Choose profile and model** beside the message box to switch profiles. Open **Scenarios, permissions and preferences…** to save a custom profile or set your default. Saved profiles, board density, table columns, calendar settings and Compass reading preferences sync across devices.

Visit **Settings → General → Preference sync** to check for changes. Drafts and device permissions stay local. [See the sync guide](docs/preference-sync.md#english).

## A journal for meals, water and sleep

Use [Wellness](docs/wellness.md#english) to log a meal or a nap by hand. Or choose **Log with Arona**, attach a photo and type “Lunch plus 350 mL of water.” Confirm the proposed entries together. HEIC and HEIF still photos up to 30 MiB are supported.

Ask Arona to comment using your own model and preferences. Compare days, weeks, months, quarters, years or custom periods. You can share meals and water with individual friends. Sleep logs and saved reviews stay private.

| Compare logged days | Overnight sleep and naps |
| --- | --- |
| [![Monthly review and hydration chart](docs/screenshots/3.2/review.png)](docs/screenshots/3.2/review.png) | [![Sleep trends by wake date](docs/screenshots/3.2/sleep.png)](docs/screenshots/3.2/sleep.png) |

Screenshots use synthetic data. Use the packages below or [build the current source](docs/build-3.md). Verify the backup and [upgrade path](docs/release-3.6.1.md#english) before switching versions.

## Install 3.6.1

| Target | Downloads and instructions |
| --- | --- |
| New Docker installation on Linux amd64 | [Docker image](https://github.com/KanameMadoka520/Astering/releases/download/v3.6.1/astering-v3.6.1-linux-amd64.docker.tar.gz) · [Compose kit](https://github.com/KanameMadoka520/Astering/releases/download/v3.6.1/astering-v3.6.1-compose.tar.gz) · [Setup](deploy/standalone/README.md) |
| Native Linux amd64 | [Binary and web client](https://github.com/KanameMadoka520/Astering/releases/download/v3.6.1/astering-v3.6.1-linux-amd64.tar.gz) · [Operator guide](docs/rewrite/OPERATOR-GUIDE.en.md) |
| Android 8.0+ on ARM64 | [Signed APK](https://github.com/KanameMadoka520/Astering/releases/download/v3.6.0/astering-v3.6.0-aster.85-android.apk) · [Android sources](android/) |
| Source and checksums | [Source snapshot](https://github.com/KanameMadoka520/Astering/releases/download/v3.6.1/astering-v3.6.1-source.tar.gz) · [SHA256SUMS](https://github.com/KanameMadoka520/Astering/releases/download/v3.6.1/SHA256SUMS) · [Release notes](docs/release-3.6.1.md) |

**New installation.** Verify the two Docker archives and load the local image. Follow the [Compose instructions](deploy/standalone/README.md) to create a private configuration, provision PostgreSQL and create the first user. The app binds to `127.0.0.1:13458`. Registration and outbound jobs are disabled in this configuration. Set up [HTTPS](docs/rewrite/REVERSE-PROXY.en.md) before remote access.

**Existing installation.** Rehearse on an isolated copy and verify a restorable backup of the database, files, service secret and configuration before switching. The native database is PostgreSQL. Read the [operator guide](docs/rewrite/OPERATOR-GUIDE.en.md) before migrating from `2.7.1-aster.81`. Run `migrate init` only on an empty database. Once users have resumed writing, preserve the latest data through any rollback.

**Android.** The signed `3.6.0-aster.85` APK uses the Android file picker to save downloads from Drive, tasks and chat. Enter your own HTTPS URL on first launch. Existing users can check for updates in client settings. Save recordings and drafts before installing the upgrade. Offline speech models can be downloaded separately.

## Working with Astering

The screenshots come from a synthetic coastal trail project in an isolated installation.

[![A four-column board with parent and child tasks, labels and review stages](docs/screenshots/3.0/board.png)](docs/screenshots/3.0/board.png)

- **Plan and review.** Group tasks by parent, focus on one group, track time and move work through the board. Compare project checkpoints before restoring. Comments, actual routine check-ins and current access rights survive a content restore.
- **Capture context.** Keep timestamped transcripts and edited notes separately. Reuse a drive file across tasks. Images saved as task attachments survive removal of the originating conversation.
- **Schedule work.** Compare dates across projects, inspect a day in detail, sync through CalDAV and set up recurring actions.
- **Delegate deliberately.** Arona can inspect selected notes, check for existing tasks, propose changes or use allowed tools. Each operation is subject to the current user's access. The built-in profiles are **Full access**, **Chat only**, **Ask**, **Review each change**, **Assist** and **Batch**. Full access enables reads, writes and supported deletions in Projects & tasks, Compass, Notes and Wellness with no step-by-step approval. It enables automatic search and read-only subagents. MCP connections are selected separately for each chat. The selected model can receive chat content and relevant tool results, while selected MCP services receive their call arguments.

| Schedule | Field notes |
| --- | --- |
| [![Monthly calendar and daily agenda](docs/screenshots/3.0/calendar.png)](docs/screenshots/3.0/calendar.png) | [![Note library and long-form editor](docs/screenshots/3.0/note.png)](docs/screenshots/3.0/note.png) |

## For developers

[`server/`](server/) is a Rust workspace using Axum, Tokio, SQLx and PostgreSQL. The service hosts the API, CalDAV, background work and the bundled [Svelte 5 web client](web/). Vite compiles the TypeScript application. Three.js powers optional terrain views. The [agent runtime](server/crates/agent-runtime/) handles model, speech and MCP protocols. [Android](android/) provides a WebView, origin-scoped native bridge, recording, notifications and updates.

The Go server, Vue client and desktop app are archived on [legacy/v2.7.1-aster.81](https://github.com/KanameMadoka520/Astering/tree/legacy/v2.7.1-aster.81). The 3.x branch contains the [SDK](sdk/), [shared assets and translations](assets/), [compatibility fixtures](compat/v81/) and the independent [Veans CLI](veans/).

The release Dockerfile takes an unpacked Linux runtime archive as its build context. For a build from a Git checkout see the [build guide](docs/build-3.md), [architecture map](docs/architecture-3.md) and [contribution guide](CONTRIBUTING.md).

## Credits and licensing

Thank you to [Vikunja and its contributors](README.upstream.md) and [YHMX](https://github.com/KanameMadoka520/YHMX). The application code is distributed under [AGPL-3.0-or-later](LICENSE). Artwork, fonts and third-party components have their own terms, including CC BY-NC 4.0 for certain YHMX visuals. The public release uses an [original assistant avatar](assets/arona/README.md). Consult the [artwork inventory](docs/rewrite/ARTWORK.md), [additional license evidence](docs/license-evidence-3.md) and `site/credits/` in the runtime package.

[Security reporting](.github/SECURITY.md) · [Issues](https://github.com/KanameMadoka520/Astering/issues)
