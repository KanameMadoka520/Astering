"""Linux host plan checks without Docker, service data or live secrets."""

from copy import deepcopy
import json
import unittest

from host_plan import FILES, PLACEHOLDER, SOCKET, validate
from legacy_host import check_activity, check_sessions


class Observation(unittest.TestCase):
    def test_idle_only_when_all_other_clients_are_gone(self):
        idle = dict(other=0, local=0, remote=0, transactions=0, readiness=0)
        check_sessions(json.dumps(idle))
        for data in (
            idle | dict(other=1, local=1, readiness=1),
            idle | dict(other=1, remote=1),
            idle | dict(other=1, local=1, transactions=1),
            idle | dict(unknown=0),
            idle | dict(local=False),
            idle | dict(transactions=-1),
            idle | dict(other=1),
            {},
        ):
            with self.subTest(data=data), self.assertRaises(ValueError):
                check_sessions(json.dumps(data))

    def setUp(self):
        self.report = {
            "format": 1,
            "observation_only": True,
            "standby": False,
            "schema_revision": 0,
            "not_observed": ["legacy_exports_and_process_queues"],
            "work": dict.fromkeys(
                [
                    "import_claims",
                    "import_upload_refs",
                    "file_purges",
                    "notes_queued",
                    "notes_running",
                ],
                0,
            ),
            "connections": {"prepared_transactions": 0},
            "rollback_holds": {},
        }

    def test_receipts_distinct_from_in_flight_work(self):
        check_activity(self.report, 0, rollback=False)
        self.report.update(schema_revision=11, rollback_holds={"warnings_finished": 1})
        check_activity(self.report, 11, rollback=False)
        with self.assertRaises(ValueError):
            check_activity(self.report, 11, rollback=True)
        self.report["rollback_holds"]["warnings_finished"] = 0
        check_activity(self.report, 11, rollback=True)

    def test_declines_partial_or_unsettled_inventory(self):
        for replacement in [
            {"standby": True},
            {"observation_only": False},
            {"schema_revision": 1},
            {"work": {}},
            {"work": {**self.report["work"], "notes_running": 1}},
            {"not_observed": []},
            {"connections": {"prepared_transactions": 1}},
            {"rollback_holds": {"reminders": 0}},
        ]:
            with self.subTest(replacement=replacement), self.assertRaises(ValueError):
                check_activity(self.report | replacement, 0, rollback=False)


class Plan(unittest.TestCase):
    def setUp(self):
        old = {
            "image": "example.81",
            "environment": {
                "ASTERING_DATABASE_TYPE": "postgres",
                "ASTERING_DATABASE_HOST": "postgres",
                "ASTERING_DATABASE_USER": "user",
                "ASTERING_DATABASE_DATABASE": "db",
                "ASTERING_DATABASE_PASSWORD": "synthetic-private",
                "ASTERING_NAVIGATION_SOCKET": SOCKET + "/recognize.sock",
                "ASTERING_SERVICE_SECRET": "synthetic-private",
                "ASTERING_SERVICE_PUBLICURL": "https://example.test/",
                "ASTERING_SERVICE_ENABLEREGISTRATION": "false",
            },
            "volumes": [
                {"type": "bind", "target": FILES, "source": "/example/one"},
                {"type": "bind", "target": SOCKET, "source": "/example/two", "read_only": True},
            ],
            "ports": [{"host_ip": "127.0.0.1", "target": 3456, "published": "3456"}],
        }
        self.previous = {
            "services": {
                "astering": old,
                "postgres": {"image": "postgres"},
                "navigation": {"image": "model"},
            }
        }
        self.next = deepcopy(self.previous)
        self.service = self.next["services"]["astering"]
        self.service.update(
            {
                "user": "1000:1000",
                "image": PLACEHOLDER,
                "pull_policy": "never",
                "cap_drop": ["ALL"],
                "security_opt": ["no-new-privileges:true"],
                "read_only": True,
                "tmpfs": ["/tmp:uid=1000,gid=1000,mode=0700,size=256m"],
                "stop_grace_period": "30m0s",
                "healthcheck": {"test": ["CMD", "bash", "-euc", "GET /ready HTTP/1.1 ... 200"]},
            }
        )
        self.service["environment"]["ASTERING_FILES_BASEPATH"] = FILES

    def audit(self):
        validate(self.previous, self.next, PLACEHOLDER, inspect_paths=False)

    def rejected(self):
        with self.assertRaises(ValueError) as caught:
            self.audit()
        self.assertNotIn("synthetic-private", str(caught.exception))

    def test_only_site_service(self):
        self.audit()
        self.next["services"]["postgres"]["image"] = "other"
        self.rejected()

    def test_secret_drift_is_not_reported(self):
        self.service["environment"]["ASTERING_SERVICE_SECRET"] = "other-synthetic-private"
        self.rejected()

    def test_healthcheck(self):
        self.service["healthcheck"]["test"] = ["CMD", "oldbinary", "healthcheck"]
        self.rejected()

    def test_uid(self):
        self.service["user"] = "10001:10001"
        self.rejected()

    def test_port(self):
        for plan in (self.previous, self.next):
            plan["services"]["astering"]["ports"][0]["host_ip"] = "0.0.0.0"
        self.rejected()

    def test_read_only_socket(self):
        for plan in (self.previous, self.next):
            del plan["services"]["astering"]["volumes"][1]["read_only"]
        self.rejected()

    def test_mounted_source(self):
        self.service["volumes"][0]["source"] = "/different"
        self.rejected()

    def test_short_stop(self):
        self.service["stop_grace_period"] = "45s"
        self.rejected()

    def test_registration_closed(self):
        for plan in (self.previous, self.next):
            plan["services"]["astering"]["environment"]["ASTERING_SERVICE_ENABLEREGISTRATION"] = (
                "true"
            )
        self.rejected()


if __name__ == "__main__":
    unittest.main()
