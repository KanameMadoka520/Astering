"""A partial log or a lost authorization refusal must not pass parity."""
import unittest
from compare_agent import check


class Witness(unittest.TestCase):
    def setUp(self):
        self.target = {"allowed": 1, "refused": 0}
        self.lines = ["test result: ok.", "A3AGENT rust allowed 1", "A3AGENT rust refused 0"]

    def test_exact(self):
        self.assertEqual(check("\n".join(self.lines), "rust", self.target), self.target)

    def test_missing_result_or_marker(self):
        for i in range(len(self.lines)):
            with self.assertRaises(ValueError):
                check("\n".join(self.lines[:i] + self.lines[i+1:]), "rust", self.target)

    def test_corrupted_witnesses(self):
        for marker in ["A3AGENT v81 allowed 1", "A3AGENT rust allowed 1", "A3AGENT rust ! 0",
                       "A3AGENT rust extra 1", "--- SKIP: omitted", "--- FAIL: failing"]:
            with self.assertRaises(ValueError):
                check("\n".join(self.lines+[marker]), "rust", self.target)

    def test_unauthorized_success(self):
        self.lines[-1] = "A3AGENT rust refused 1"
        with self.assertRaises(ValueError):
            check("\n".join(self.lines), "rust", self.target)


if __name__ == "__main__":
    unittest.main()
