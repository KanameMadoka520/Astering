"""Exercise the zero-client test against real health probes on disposable PostgreSQL."""

import json
from pathlib import Path
import sys

from postgres_versions import database
from restore import verify_lab

sys.path.insert(0, str(Path(__file__).parent / "distribution"))
from legacy_host import SESSIONS, check_sessions  # noqa: E402


def observe(sql, target):
    assert target in ("synthetic", "postgres")
    # psql and the readiness process run in the same private, throwaway
    # container. No host paths, connection strings or application data.
    script = r"""
        CREATE TEMP TABLE activity (report jsonb);
        \! (for i in $(seq 1 36); do pg_isready -U lab -d DATABASE_NAME || exit 1; done; touch /tmp/probe-DATABASE_NAME) >/dev/null 2>&1 &
        DO $$
        DECLARE until_time timestamptz := clock_timestamp() + interval '2 seconds';
        BEGIN
            WHILE clock_timestamp() < until_time LOOP
                PERFORM pg_stat_clear_snapshot();
                INSERT INTO activity SELECT (OBSERVATION)::jsonb;
                PERFORM pg_sleep(0.001);
            END LOOP;
        END $$;
        SELECT jsonb_build_object(
            'samples',count(*),
            'busy',count(*) FILTER (WHERE (report->>'other')::int > 0),
            'probe',count(*) FILTER (WHERE (report->>'readiness')::int > 0),
            'tcp',count(*) FILTER (WHERE (report->>'remote')::int > 0),
            'finished',(pg_stat_file('/tmp/probe-DATABASE_NAME',true)).size IS NOT NULL
        ) FROM activity;
    """.replace("DATABASE_NAME", target).replace("OBSERVATION", SESSIONS)
    result = json.loads(sql(script))
    print(target, result, flush=True)
    assert result["samples"] > 100 and not result["tcp"] and result["finished"]
    if target == "synthetic":
        assert result["busy"] >= result["probe"] > 0
    else:
        assert not result["busy"]
    check_sessions(sql(SESSIONS))


if __name__ == "__main__":
    verify_lab()
    with database("18") as (_, sql):
        check_sessions(sql(SESSIONS))
        observe(sql, "synthetic")
        observe(sql, "postgres")
    print("PASS health probes and strict idle database accounting")
