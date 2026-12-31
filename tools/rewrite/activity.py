"""Count-only PostgreSQL activity snapshots with isolated .81 and current schemas."""

import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import time

from restore import candidate_binary, database, dump, manifest, restore, verify_lab
from tasks_contention import observe
from traffic_http import config, sql


BASE = """
INSERT INTO migration_status(user_id,migrator_name,started_at,active_user_id,upload_file_id)
 VALUES (1,'private_probe_x',now(),1,999);
INSERT INTO drive_files(file_id,owner_id,purging) VALUES (999,1,true);
INSERT INTO aster_note_organizations(owner_id,note_id,session_id,connection_id,model,source,
 source_revision,source_end_id,source_article,source_bytes,status,phase,attempt,result,error,work,created,updated)
 SELECT 1,901,'private_probe_x','private_probe_x','local','article',1,0,'private_probe_x',10,
   status,'test',1,'','','',now(),now() FROM (VALUES ('running'),('queued'),('completed')) AS t(status);
INSERT INTO project_version_schedules(project_id,next_run_at) VALUES (919191,now()-interval '2 hours');
INSERT INTO sessions(id,user_id,token_hash,last_active,created)
 VALUES ('private_probe_x',1,'private_probe_x',now(),now());
"""

ADDITIONS = """
INSERT INTO astering_reminder_receipts(reminder_id,task_id,trigger_at) VALUES (1,1,now());
INSERT INTO astering_account_cleanup(owner_id) VALUES (999);
WITH hook AS (
 INSERT INTO webhooks(target_url,events,secret,created_by_id,created,updated)
 VALUES ('https://invalid.invalid/','[]','private_probe_x',1,now(),now()) RETURNING id
)
INSERT INTO astering_webhook_outbox(hook_id,owner_id,project_id,event_name,payload,available_at,lease)
 SELECT id,1,1,'test','{}',now()+k*interval '1 hour',
  CASE WHEN k<>0 THEN '51ca1e96-71f0-4202-bef6-20a87fdeeba0'::uuid END
 FROM hook CROSS JOIN generate_series(-1,1) k;
INSERT INTO astering_notification_outbox(user_id,recipient,trigger_at,task_ids,sending_at)
 SELECT min(id),'private_probe_x',now(),ARRAY[123],CASE WHEN k=1 THEN now() END
 FROM users CROSS JOIN generate_series(0,1) k GROUP BY k;
INSERT INTO astering_overdue_receipts(user_id,local_day,trigger_at,mail,hooks,processed)
 SELECT min(id),current_date-k,now(),true,false,k>0 FROM users CROSS JOIN generate_series(0,1) k GROUP BY k;
INSERT INTO astering_account_warnings(user_id,subject_id,kind,deadline,recipient,sending_at,finished_at)
 SELECT min(id),0,'deletion.1',now()+k*interval '1 day','private_probe_x',
        CASE WHEN k>0 THEN now() END, CASE WHEN k>1 THEN now() END
 FROM users CROSS JOIN generate_series(0,2) k GROUP BY k;
INSERT INTO aster_totp_replay(user_id,last_step)
 SELECT min(id),floor(extract(epoch from now())/30)::bigint+200 FROM users
 ON CONFLICT(user_id) DO UPDATE SET last_step=excluded.last_step;
INSERT INTO astering_cleanup_receipts(digest,user_id,expires_at)
 SELECT decode(repeat('00',32),'hex'),min(id),floor(extract(epoch from now()))::bigint+300 FROM users;
INSERT INTO astering_note_creations(owner_id,request_id)
 SELECT min(id),'2c5e33ab-1a2e-40f3-bbbc-6fd8ff379832'::uuid FROM users;
INSERT INTO astering_compass_creations(owner_id,request_id)
 SELECT min(id),'5564c2b9-082a-4ab7-9be5-08425c2a259e'::uuid FROM users;
INSERT INTO astering_task_creations(actor_id,request_id,project_id,submission)
 SELECT min(id),'926c4fe3-7808-4213-a5a2-fd60bd2a3d92',1,decode(repeat('4e',32),'hex') FROM users;
INSERT INTO astering_wellness_settings(user_id,preference)
 SELECT min(id),'private_probe_x' FROM users;
INSERT INTO astering_wellness_operations(owner_id,operation_id)
 SELECT min(id),'f642f262-b630-4a56-99dc-0a6ea3cb93b2' FROM users;
"""

HOLDS = set(
    """
reminders account_cleanups webhooks_waiting webhooks_leased webhooks_expired
mail_waiting mail_in_flight_or_unknown overdue_pending overdue_processed
warnings_waiting warnings_in_flight_or_unknown warnings_finished
sign_in_replay_windows cleanup_confirmations note_creations compass_creations task_creations compass_audiences
wellness_entries wellness_photos wellness_settings wellness_shares wellness_comments
wellness_sleep wellness_reviews wellness_operations
note_members writing_events attributed_revisions
staged_wellness_photos additional_wellness_photos
""".split()
)


def check(db, folder):
    env = config(db, folder)

    def cli(action="activity", error=False):
        result = subprocess.run(
            [candidate_binary(), "migrate", action],
            env=env,
            timeout=15,
            text=True,
            capture_output=True,
        )
        assert "private_probe_x" not in result.stdout + result.stderr
        if error:
            assert result.returncode > 0 and not result.stdout.strip(), (action, result.returncode)
            if action == "rollback-additions":
                assert "Rollback refused: Wellness user data still exists" in result.stderr
            return
        assert result.returncode == 0, (action, result.stderr[-220:])
        if action != "activity":
            return
        report = json.loads(result.stdout)
        assert report["observation_only"] and not report["standby"] and report["format"] == 1
        assert abs(time.time() - report["snapshot_unix"]) < 15
        assert {
            "legacy_exports_and_process_queues",
            "agent_archive_and_automations",
            "recordings_and_streams",
        } <= set(report["not_observed"])
        for section in ("connections", "work", "recent_and_scheduled", "rollback_holds"):
            assert all(type(count) is int and count >= 0 for count in report[section].values())
        return report

    baseline = cli()
    assert baseline["schema_revision"] == 0 and baseline["rollback_holds"] == {}
    assert not any(baseline["work"].values())
    sql(db, BASE)
    before = manifest(db, folder)
    with observe(db) as peer:
        assert peer("BEGIN; SELECT pg_try_advisory_xact_lock(0,93214)") == "t"
        report = cli()
        assert report["connections"]["idle_in_transaction"] >= 1
        assert report["connections"]["other_advisory_locks"] >= 1
        assert peer("ROLLBACK; SELECT 1") == "1"
    assert report["work"] == dict(
        import_claims=1, import_upload_refs=1, file_purges=1, notes_queued=1, notes_running=1
    ), report["work"]
    assert (
        report["recent_and_scheduled"]["project_versions_due"]
        == baseline["recent_and_scheduled"]["project_versions_due"] + 1
    )
    assert report["recent_and_scheduled"]["sessions_touched_5m"] >= 1
    assert manifest(db, folder) == before
    print(
        "PASS .81 unchanged tables, files and sequences. Idle transaction, independent lock, import reference and recent activity.",
        flush=True,
    )
    cli("up")
    current = cli()
    assert current["schema_revision"] >= 17
    assert set(current["rollback_holds"]) == HOLDS
    sql(db, ADDITIONS)
    before = manifest(db, folder)
    live = cli()
    assert live["work"] == report["work"]
    empty_holds = {"compass_audiences", "wellness_entries", "wellness_photos",
                   "wellness_shares", "wellness_comments", "wellness_sleep", "wellness_reviews",
                   "note_members", "writing_events", "attributed_revisions",
                   "staged_wellness_photos", "additional_wellness_photos"}
    assert live["rollback_holds"] == {k: int(k not in empty_holds) for k in HOLDS}, live["rollback_holds"]
    cli("rollback-additions", error=True)
    assert manifest(db, folder) == before
    print(
        "PASS revision",
        live["schema_revision"],
        len(HOLDS),
        "rollback counters and refused rollback retained all data.",
        flush=True,
    )
    with observe(db) as peer:
        assert peer("BEGIN; SELECT pg_try_advisory_xact_lock(18311991,301)") == "t"
        cli(error=True)
        assert (
            peer("ROLLBACK; BEGIN; LOCK TABLE drive_files IN ACCESS EXCLUSIVE MODE; SELECT 1")
            == "1"
        )
        cli(error=True)
        assert peer("ROLLBACK; SELECT 1") == "1"
    sql(
        db,
        """
        UPDATE aster_totp_replay SET used_steps='{}',last_step=0;
        UPDATE astering_cleanup_receipts SET expires_at=1;
        UPDATE astering_note_creations SET expires_at=now()-interval '1 day';
        UPDATE astering_compass_creations SET expires_at=now()-interval '1 day';
        UPDATE astering_task_creations SET expires_at=now()-interval '1 day';
        UPDATE astering_account_warnings SET finished_at=now();
    """,
    )
    after = cli()["rollback_holds"]
    for k in (
        "sign_in_replay_windows",
        "cleanup_confirmations",
        "note_creations",
        "compass_creations",
        "task_creations",
        "warnings_in_flight_or_unknown",
        "warnings_waiting",
    ):
        assert not after[k], (k, after[k])
    assert after["warnings_finished"] == 3
    assert after["mail_in_flight_or_unknown"] == 1
    assert after["mail_waiting"] == 1
    sql(db, "ALTER TABLE migration_status RENAME COLUMN active_user_id TO inactive")
    cli(error=True)
    print(
        "PASS contention and drift produce no report. Expired and finished rows distinguished.",
        flush=True,
    )


def main():
    verify_lab()
    with TemporaryDirectory() as work, database("a") as db:
        path = Path(work) / "base.dump"
        folder = Path(work) / "files"
        folder.mkdir()
        (folder / "private_probe_x").write_bytes(b"synthetic missing from catalog")
        restore(db, path, dump("reference", path))
        check(db, folder)
    with TemporaryDirectory() as work, database("b") as db:
        result = subprocess.run(
            [candidate_binary(), "migrate", "activity"],
            env=config(db, work),
            text=True,
            capture_output=True,
            timeout=10,
        )
        assert result.returncode > 0 and not result.stdout.strip()
        assert sql(db, "select count(*) from pg_tables where schemaname='public'") == "0"
    print("PASS empty database not initialized.")


if __name__ == "__main__":
    main()
