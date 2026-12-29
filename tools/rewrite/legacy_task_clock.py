"""Observe committed .81 task clock writes in the disposable roundtrip fixture."""

from contextlib import contextmanager, nullcontext
from time import monotonic, sleep
from urllib.parse import urlsplit

from restore import created, out, psql


@contextmanager
def legacy_task_clock(base, task_id):
    endpoint = urlsplit(base)
    if endpoint.hostname == "127.0.0.1":  # roundtrip.new serves Rust on loopback.
        yield lambda _count: nullcontext()
        return
    assert endpoint.scheme == "http" and endpoint.port == 3456 and endpoint.path == "/api"
    db, = created
    assert type(task_id) is int and task_id > 0

    def sql(statement):
        return out(*psql, db, "-c", statement)

    # Each listener updates the task and project in one transaction. Inserting a
    # receipt in its task trigger makes the count visible only on commit. This
    # also counts a bulk write's distinct listeners if they finish between reads.
    sql(f"""CREATE SCHEMA legacy_fixture_clock;
        CREATE TABLE legacy_fixture_clock.commits (xid xid8 PRIMARY KEY);
        CREATE FUNCTION legacy_fixture_clock.capture() RETURNS trigger LANGUAGE plpgsql
        AS $$ BEGIN
          INSERT INTO legacy_fixture_clock.commits VALUES (pg_current_xact_id())
          ON CONFLICT DO NOTHING;
          RETURN NEW;
        END $$;
        CREATE TRIGGER legacy_fixture_clock AFTER UPDATE OF updated ON tasks
        FOR EACH ROW WHEN (OLD.id={task_id}) EXECUTE FUNCTION legacy_fixture_clock.capture()""")

    def committed():
        return int(sql("SELECT count(*) FROM legacy_fixture_clock.commits"))

    @contextmanager
    def wait_for(count):
        assert type(count) is int and count > 0
        expected = committed() + count
        yield
        deadline = monotonic() + 8
        while True:
            actual = committed()
            assert monotonic() < deadline, ("missing .81 task clock commits", expected, actual)
            if actual == expected:
                return
            assert actual < expected, ("unexpected .81 task clock commits", expected, actual)
            sleep(.025)

    try:
        yield wait_for
    finally:
        sql("""DROP TRIGGER legacy_fixture_clock ON tasks;
               DROP FUNCTION legacy_fixture_clock.capture();
               DROP TABLE legacy_fixture_clock.commits;
               DROP SCHEMA legacy_fixture_clock""")
