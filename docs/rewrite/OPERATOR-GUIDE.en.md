# Astering 3.0 candidate operator guide

[简体中文](OPERATOR-GUIDE.zh-CN.md)

Use this guide to run the Rust service and its bundled Svelte web client on your own Linux machine. The commands assume a separate environment, synthetic data and an approved local archive. The existing .81 site keeps running in its own environment. This guide uses a separate database, file tree, configuration and loopback address. The README's SQLite installation example applies to .81. The current candidate uses PostgreSQL with the `public` schema.

| Area | Status |
| --- | --- |
| Local candidate package | Recorded Linux amd64 packages support archive verification, installation into an empty database, task and attachment checks, and upgrade, rollback and re-upgrade rehearsals with synthetic data. |
| Artwork and dependencies | The self-use package retains the original Arona avatar. See `site/credits/` for third-party licenses, notices and sources. External distribution requires separate verification of rights for the avatar and other assets. |
| Release and target environment | The final package and its end-to-end acceptance, actual host identity and proxy/TLS, restoration of the latest consistent backup, and reconciliation of external deliveries still need target-specific verification. Physical Android devices, background recording in WebView and actual reminder delivery are separate acceptance items. |

Match the archive's commit and digest to the [package records](DISTRIBUTION.md), [container rehearsal](HANDOVER.md), [dependency and asset inventory](DEPENDENCIES.md) and [current status](STATUS.md). Each record applies to its stated revision.

## Quick trial from the private ZIP

**Start with a new, empty database.** Reopen an existing `STATE` with its original kit. To keep the data while changing builds, back up first and use a separate copy for the [upgrade rehearsal](PRIVATE-INSTALL.md). Never run `init` against an existing installation. The example uses PostgreSQL port `5432`. Leave local web port `13458` free.

Run the following commands in the extracted kit as an ordinary Linux x86-64 user. First check that the host provides glibc 2.34 or later and `libgcc_s.so.1`. You will also need Python 3.11+, Bash, GNU tar, coreutils, cmp, flock, OpenSSL and an empty local PostgreSQL database owned by a dedicated role. See the SQL in the kit’s 开始使用.md or adjust every name in the [installation example](PRIVATE-INSTALL.md). If a database or role of the same name already exists, choose unique names for this trial. Keep the existing credentials unchanged. Keep this test role's password in a protected file. Replace the port, database, role and password path with your local values.

```bash
bash start-local.sh verify
bash start-local.sh init 5432 astering_trial_349f astering_trial_349f "$HOME/.astering-trial-349f-db-password"
```

Set separate passwords for `lab-operator` and `lab-peer`. The quick launcher disables registration, email, webhooks, automations, reminders and Bark delivery. It clears inherited environment variables. Network access remains available. Manually using a configured external service can still send data to it. You can save a reminder here. For actual delivery use the manual launch in section 2 with the settings from section 4. After the server starts listening, open <http://127.0.0.1:13458/> on this machine and follow section 3. Press Ctrl+C to stop. Use the absolute `STATE` path printed during setup to reopen the trial, for example `bash start-local.sh open "/home/me/astering-lab.ABC12345"`. Keep that directory private. Retain the database, password file and extracted kit.

The launcher verifies both the archive and installed files. It rejects an instance locked by another process, a busy web port or a nonempty database during initialization. The preflight does not reserve the port. If a port conflict occurs after migration, keep the state directory, free the port and use the original kit to run `open`. It keeps the state directory once migration begins. If account creation was interrupted after migration, `open` prompts for pending accounts. See section 6 for diagnostics. Sections 1 and 2 provide the manual alternative. Initialize each database only once.

## Move personal content from the previous trial kit

1. From the previous kit’s extracted directory, run `bash start-local.sh open "/absolute/path/to/old-state"`. Sign in to the old account whose content you want to move. Go to **Account and display → Account settings → Export personal data**, then choose **Request export** or **Request fresh export**. Enter that account’s password when prompted. Wait until the page says a new archive is ready, then choose **Download ZIP**. Keep the ZIP intact. You can download it directly from the page without waiting for email.
2. After the download completes, close the old kit’s browser tabs and press Ctrl+C in its terminal to stop it. Both kits use `http://127.0.0.1:13458/`, so the old kit must release the port before you start the new one. Follow the new kit’s startup instructions with a separate empty database, dedicated database role, password file and state directory. Keep the previous kit, state directory, database and password file together. To reopen the previous trial, use its original kit and `STATE`.
3. Open the new kit in a different browser profile to keep the two same-origin sites’ caches, site data and sign-in sessions separate. Sign in to the new trial account, then go to **Account and display → Account settings → Import data → Astering / Vikunja**. Choose **Select file**, **Review import** and **Start import**. When the page says **Import complete**, choose **View projects** and check projects, task descriptions, views and attachments. Check the result before importing again, since another import can create duplicates.

The personal ZIP carries personal content. Preserve account identities, existing sharing permissions, service secrets and external connection settings through a separate instance backup. Export Compass content and Arona conversations separately, and download Drive files that you saved outside task attachments. To move the whole instance, stop writes and back up the database, file directory, original secrets and configuration together. Include the objects and their version inventory from the same point in time if you use object storage. Verify the restore on an isolated copy.

## 1. Verify the archive

Obtain the archive from a trusted local source, and obtain its expected commit and SHA-256 from the independently retained delivery record. Run the first command in the extracted private kit or a matching source checkout. The verifier uses the Python 3.11+ standard library. If you have only the trusted tar.gz, use the independent digest check in section 2 and confirm the matching revision in the delivery record. Set `ARCHIVE` to the archive's absolute local path, `REVISION` to the recorded commit and `ARCHIVE_SHA256` to the recorded digest. Establish the source's provenance before checking the digest and manifest.

```bash
python3 -B tools/rewrite/distribution/package.py "$ARCHIVE" \
  --commit "$REVISION" --sha256 "$ARCHIVE_SHA256"
```

The optional rehearsal below requires the matching Git checkout, Python requests, Docker, Compose and cached images. Skip to section 2 when using only the private kit. It creates a randomly named project and a private network with no published database or app ports. Expect a matching version, successful initialization, a working web entry point and static assets, and the same task and original attachment after replacing the app.

```bash
python3 -B tools/rewrite/distribution/rehearse.py "$ARCHIVE" \
  --commit "$REVISION" --sha256 "$ARCHIVE_SHA256"
```

## 2. Install into an empty database and open the web client

This example runs the verified archive in the foreground on the host. Use Linux x86-64 with the GNU loader, glibc 2.34 or later and `libgcc_s.so.1`, GNU `sha256sum`, `openssl`, a free loopback port and a dedicated local PostgreSQL instance. The isolated rehearsal uses PostgreSQL 18.7, as recorded in the [container rehearsal](HANDOVER.md). Have the database administrator create an empty database owned by a dedicated, non-superuser application role with permission to create and manage application objects in `public`. Set `LAB_PG_PORT`, `LAB_PG_NAME`, `LAB_PG_USER` and `LAB_PG_PASSWORD_FILE` for that database. The last variable is the absolute path to a protected local file containing just the database password.

Save the block as a script. Run it with Bash in an interactive terminal free of existing site variables so pasted commands cannot land in a password prompt. Set `ARCHIVE` and `ARCHIVE_SHA256` as in section 1. This example keeps the runtime, keys and files in a new directory under your home directory. Keep the archive in a directory you control and verify and extract the same file. The example uses environment variables. If you use a configuration file, pass `--config /absolute/path/to/lab-config.yml` consistently to the relevant commands. Run under an ordinary OS account and retain the state directory until you have verified the rehearsal and backup.

```bash
set -e
umask 077
[[ "${ARCHIVE_SHA256:?}" =~ ^[0-9a-f]{64}$ ]] || exit 1
[[ "${ARCHIVE:?}" = /* && -f "$ARCHIVE" ]] || exit 1
actual=$(sha256sum < "$ARCHIVE")
[[ "${actual%% *}" == "$ARCHIVE_SHA256" ]] || { echo "SHA-256 mismatch" >&2; exit 1; }
STATE=$(mktemp -d "$HOME/astering-lab.XXXXXXXX")
printf 'STATE=%s\n' "$STATE"
mkdir "$STATE/runtime" "$STATE/files"
tar -xzf "$ARCHIVE" -C "$STATE/runtime"
APP="$STATE/runtime/astering"
openssl rand -hex 32 >"$STATE/service-secret"

unset DATABASE_URL
export ASTERING_DATABASE_TYPE=postgres ASTERING_DATABASE_SCHEMA=public
export ASTERING_DATABASE_HOST="127.0.0.1:${LAB_PG_PORT:?}"
export ASTERING_DATABASE_DATABASE="${LAB_PG_NAME:?}"
export ASTERING_DATABASE_USER="${LAB_PG_USER:?}"
export ASTERING_DATABASE_PASSWORD_FILE="${LAB_PG_PASSWORD_FILE:?}"
export ASTERING_SERVICE_SECRET_FILE="$STATE/service-secret"
export ASTERING_SERVICE_INTERFACE=127.0.0.1:13458
export ASTERING_SERVICE_PUBLICURL=http://127.0.0.1:13458/
export ASTERING_SERVICE_ENABLEREGISTRATION=false
export ASTERING_SERVICE_TIMEZONE=Etc/UTC
export ASTERING_FILES_BASEPATH="$STATE/files"
export ASTERING_WEB_ROOT="$STATE/runtime/site"
export ASTERING_SERVICE_ROOTPATH="$STATE"
export ASTERING_MAILER_ENABLED=false ASTERING_WEBHOOKS_ENABLED=false
export ASTERING_JOBS_AUTOMATIONS=0 ASTERING_JOBS_REMINDERS=0 ASTERING_JOBS_MAIL=0
export ASTERING_JOBS_NOTIFICATION_MAIL=0 ASTERING_JOBS_BARK=0

"$APP" version
if [[ $("$APP" migrate status) == empty ]]; then
  "$APP" migrate init
else
  printf '%s\n' 'Expected a separate, empty PostgreSQL database.' >&2
  exit 1
fi
"$APP" migrate status
"$APP" doctor
(
  before=$(stty -g)
  trap 'stty "$before"' EXIT
  stty -echo
  "$APP" user create -u lab-operator -e lab-operator@example.test --language en
  "$APP" user create -u lab-peer -e lab-peer@example.test --language en
)
"$APP" web
```

After initialization, expect `migrate status` to report `base=.81 revisions=N/N action=status` with the revision count for the archive. `doctor` briefly creates a probe in the files directory, which the example reserves just for this rehearsal. Each account prompts twice. The script disables echo with `stty` before prompting and restores the terminal settings afterward. For unattended operation use a protected pipe with `--password-stdin`. Avoid scripting replies to interactive prompts. This example creates two ordinary accounts for sharing tests. Choose a separate password for each. Skip the second `user create` line for a single-user trial. Record the numeric IDs and the printed state directory. Keep registration closed. With the app running in the foreground, open `http://127.0.0.1:13458/` from the same machine. Use a second terminal for the loopback probes. Press Ctrl+C in the first terminal for a normal shutdown when you finish.

```bash
curl --noproxy '*' -fsS http://127.0.0.1:13458/ready
curl --noproxy '*' -fsS http://127.0.0.1:13458/web-version.json
```

## 3. Complete your first workflow

1. Sign in with the temporary account. Under **Account and display → Account settings → General**, select the language, time zone and default view, then save. Start by using the same time zone when checking the dashboard, calendar and reminders.
2. Select **New project** from the dashboard. Open its list or board, add a synthetic task and open the task details. Add a description and due time. For an explicit notification, set a reminder time as well. Move the task on the board, read its dates back in the calendar agenda, then reload to verify the changes persisted.
3. Attach a synthetic text file and verify its original content from the task or Drive. Start with a text-only note and save it. Recording, Arona, remote images and connected services can wait for separate controlled tests.
4. Use a separate browser profile to sign in as the second test account, `lab-peer`, created above. Confirm it cannot read the first account's private project and attachment. Give it only the necessary project role for reading, writing or administration, then verify access and revocation. Sign out of the test accounts when finished. Use **Account and display → Account settings → Sessions** to review and revoke sessions. For local accounts where the site has enabled it, use **Two-factor** to configure two-factor authentication.

## 4. Set site roles, configuration and reminders

| Operation | Required capability or setting |
| --- | --- |
| Create an ordinary account | Use `astering user create` from a controlled terminal. Use an ordinary account for day-to-day work and take the actual numeric ID from the CLI output. |
| Manage account status and credentials | Set `ASTERING_SUPERADMIN_IDS` to the trusted numeric IDs, separated by commas. Sites with the required modules expose **Accounts**. Project access still follows resource sharing. |
| View usage totals | Set `ASTERING_USAGE_ADMIN_IDS` separately. This grants access to the corresponding usage statistics. |
| Manage outgoing mail and site settings | Set `ASTERING_SETTINGS_ADMIN_IDS` separately to access **Outgoing mail**. `user set-admin ID --admin` and `--no-admin` change the database's `is_admin` flag. Maintain each site operator list separately. |

Generate a separate service secret for an independent install. For a legacy rehearsal, preserve the original service secret, database, file tree including hidden encrypted settings, runtime identity and file permissions together. The candidate supports explicit configuration files and registered environment variables. Supported `_FILE` variables read values from files. See the [configuration inventory](CONFIG.csv) for the accepted keys. The local example uses individual database settings. If you use `DATABASE_URL`, it controls the connection target and the SSL settings must agree with it. Keep passwords, secrets and actual external addresses in controlled configuration.

On narrow screens, expand **More settings** in **Account settings** for **Notifications**, **Mobile push** and any account or mail administration pages your role can use.

Personal preferences are under **Account and display → Account settings → General → Tasks and reminders**. **Email task reminders** and **Daily overdue summary** are saved per account. Set a summary time after enabling the daily summary. Use **Notifications** to check in-app results.

- `ASTERING_JOBS_REMINDERS=1` runs explicit and recurring task reminders on the server. You can leave the job off for a first text-only session. When testing it, use a synthetic task with an explicit reminder time.
- `ASTERING_JOBS_NOTIFICATION_MAIL=1` runs the notification mail consumer and requires site SMTP. The separate `ASTERING_JOBS_MAIL=1` controls account mail such as verification, password recovery, account deletion and security notices. Saved `.tcymc-smtp.enc` settings take precedence over SMTP environment settings. Back up the file and service secret together. Use only an approved local mail sink in an isolated test.
- Find Bark under **Account and display → Account settings → Mobile push**. Each account can save one destination. `ASTERING_JOBS_BARK=1` enables server delivery. Saving settings, provider acceptance and actual receipt on a phone are separate results. Keep outbound delivery disabled for the initial install.

See [site settings](../../server/crates/app/src/system/README.md) and [reminder and mail job settings](../../server/crates/app/src/notifications/mail/README.md).

## 5. Rehearse upgrade, rollback and re-upgrade on an isolated copy

Run these commands at the root of a source checkout matching the archive commit. The private trial kit omits parts of the source required for this rehearsal.

The full legacy rehearsal uses pinned local .81, PostgreSQL and speech images. Set `SYNTHETIC_VOICE` to the approved fixture directory. This dedicated probe needs permission to set UID 1000 on temporary directories, as described in the [container rehearsal](HANDOVER.md). It generates its own accounts and files inside a randomly named test project.

```bash
python3 -Bu tools/rewrite/distribution/rehearse.py "$ARCHIVE" \
  --commit "$REVISION" --sha256 "$ARCHIVE_SHA256" \
  --host-sample "$SYNTHETIC_VOICE/generated-oral/00.wav"
```

To validate your own recovery procedure, prepare synthetic .81 data and a pinned old image inside an isolated environment, then work through the complete backup and restore sequence.

1. Record the old image, package commit and digest, runtime identity, permissions, configuration and any external storage involved. Stop accepting new work and verify receipts as active uploads, imports, exports, recording, Arona and deliveries drain. Preserve and reconcile uncertain deliveries. Stop all writers, make a consistent backup, then restore the database, files, original service secret and configuration into another isolated environment. If you use object storage, restore the matching objects to isolated storage, compare their contents with the snapshot inventory and confirm the rehearsal points only to the copy.
2. With both apps stopped, run the candidate CLI's `migrate status`, `migrate activity` and `migrate audit` against the restored copy. Verify the .81 baseline, zero other database connections including probes, and no prepared transactions, then run `migrate up`. Reserve empty-database initialization for section 2. Check migration status and audit again. Run one app version at a time. Sign in to verify the old accounts and permissions, tasks and original attachment bytes, then write new synthetic tasks and files using the candidate.
3. To roll back, drain again and back up the **latest state with the candidate's new writes**. Restore into another isolated copy, check activity, audit and database exclusivity again, run the candidate CLI's `migrate rollback-additions`, then confirm the .81 baseline with `migrate status`. The command removes supported schema additions and preserves business data. It refuses to proceed when a guard is unmet. Retain the newest copy and receipts, investigate the guard and reconcile any uncertain deliveries.
4. Start a fresh .81 process on the rolled-back copy. Read back writes from both versions and verify the other account is still denied. Complete the proxy checks below before reopening .81 to writes. Add one more write using .81, then repeat the upgrade, readback and access checks. Record the image or binary, schema revision, exit status and business checks at each stage.

**Prevent duplicate creations during rollback.** The previous server ignores receipt keys on ordinary creation routes. Enable the [legacy proxy guard](PRIVATE-INSTALL.md#回退期间保护尚未确认的新建) and the .81 upstream in the same configuration change. Keep writes paused, validate and reload the proxy, then verify the previous workers have drained and exited. On the isolated copy, check single and bulk tasks, notes, Compass entries and automations. A keyed ordinary creation must receive a proxy 409 with no upstream request. Unkeyed legacy requests must still work. Preserve the `/with-receipt` suffix and never resubmit a pending creation through an ordinary path. Remove the guard when switching back to Rust and verify worker exit again. Reconcile expired receipts against saved records before attempting a new creation.

The synthetic `package325host1` rehearsal verified `.81 → 12 → .81 → 12`. Run `migrate init` only on a fresh empty database. Use `migrate up` to upgrade an existing one. For an export in progress on .81, confirm that the archive ID changed and the requester can download the new file before stopping the service. See [legacy export checks](STOP-EXPORT.md). Database counts are observations at a point in time. Verify in-memory queues, legacy exports, files and external delivery results separately. See [consistent backup and restoration](ISOLATED-RECOVERY.md), [graceful draining](SHUTDOWN.md), [activity checks](ACTIVITY.md) and [rollback with the latest writes](ROLLBACK.md).

## 6. Troubleshoot with read-only checks

Use the relevant isolated configuration. Record the version, exit status, schema and readiness state, aggregate counts and timestamps.

| Symptom | Safe checks |
| --- | --- |
| Startup state is unclear | Run `astering version` and `astering migrate status`. A fresh database must report `empty`. If the format, revision or permissions differ from expectations, check the connection target, `public` schema and role first. |
| The process is running but the web client fails | Read `/ready` and `/web-version.json` over loopback. The CLI's `healthcheck` probes database connectivity. Confirm readiness and the web version with a real test sign-in and data readback. |
| Handover state is unclear | `astering migrate activity` reports a read-only summary on either .81 or the candidate schema. Investigate other connections, prepared transactions and work still being persisted. Probes can open database connections. |
| A role or reminder option is missing | Check the signed-in account, allowlisted IDs and enabled modules. Check personal reminder settings, explicit task reminder time, time zone and the corresponding server flag. Check the account and notification mail queues separately. |

To test file storage with a temporary write probe, use plain `doctor` in the rehearsal's own files directory. `doctor --probe-services` actively probes configured services, and `testmail` sends a message. Run these only as separate controlled tests. Share the minimum diagnostic summary and keep raw logs and configuration on the controlled machine.
