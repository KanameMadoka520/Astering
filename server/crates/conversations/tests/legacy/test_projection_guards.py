"""No database, browser or model. Reject silent drift of the reviewed ledger."""
from contextlib import redirect_stdout
import csv
from io import StringIO
import json
from pathlib import Path
import unittest

from compare_actions import cases, check_projections

HERE = Path(__file__).parent


class ProjectionGuards(unittest.TestCase):
    def setUp(self):
        rows = json.loads((HERE / "tool-cases.json").read_text())
        self.tools = {n: row["tool"] for n, row in enumerate(rows)}
        with (HERE / "projections.csv").open(newline="", encoding="utf-8") as file:
            self.rules = {r["tool"]: (set(r["only_v81"].split()), set(r["only_rust"].split()))
                          for r in csv.DictReader(file)}

    def test_registered_matrix(self):
        with redirect_stdout(StringIO()):
            check_projections(self.rules, self.tools)
        for key in ["list_project_views", "list_buckets"]:
            self.assertEqual(self.rules[key], (set(), set()))

    def test_new_data_is_rejected_even_on_reconciled_tool(self):
        for tool in ("get_task", "list_projects", "list_buckets"):
            self.rules[tool][1].add("private_value")
            with self.assertRaisesRegex(SystemExit, "Review projection of " + tool):
                check_projections(self.rules, self.tools)
            self.rules[tool][1].remove("private_value")

    def test_missing_field_or_new_tool_requires_review(self):
        delta = self.rules.copy()
        del delta["get_project"]
        with self.assertRaisesRegex(SystemExit, "Review projection of get_project"):
            check_projections(delta, self.tools)
        delta = self.rules | {"future_tool": (set(), {"title"})}
        with self.assertRaisesRegex(SystemExit, "new receipt difference"):
            check_projections(delta, self.tools)

    def test_duplicate_steps_cannot_replace_a_prior_receipt(self):
        with self.assertRaisesRegex(SystemExit, "Duplicate"):
            cases("case 1 get_task keys=id\ncase 01 get_task keys=id,private\n")


if __name__ == "__main__":
    unittest.main()
