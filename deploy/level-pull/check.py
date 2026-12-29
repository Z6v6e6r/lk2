"""Offline driver tests."""
import contextlib
import io
from pathlib import Path
import runpy
import subprocess
import sys
import unittest
from unittest.mock import patch
from uuid import UUID

root = Path(__file__).resolve().parent
sync = runpy.run_path(str(root / "pull.py"))["sync"]


class Driver(unittest.TestCase):
    def exercise(self, size, issue=None):
        rows = [dict(client=str(UUID(int=i)), id=i, before="test") for i in range(size)]
        batches = []

        def invoke(args, data, timeout):
            if isinstance(data, list):
                batches.append(len(data))
                if issue == "wrong":
                    return [dict(player=dict(externalClientId="other"))]
                if issue == "missing":
                    return [None]
                return [dict(player=dict(externalClientId=i)) for i in data]
            if data["mode"] == "list":
                return rows
            self.assertEqual(data["mode"], "dry")
            self.assertLessEqual(len(data["items"]), 100)
            return dict(planned=len(data["items"]), refused=0, applied=0, unchanged=0)

        calls = iter(["same", "same", "other"] if issue == "drift" else ["same"] * 20)
        log = io.StringIO()
        with patch.dict(sync.__globals__, invoke=invoke, target=lambda: next(calls)), \
                patch.object(Path, "read_text", return_value="fixture"), \
                contextlib.redirect_stdout(log), contextlib.redirect_stderr(log):
            rc = sync("dry")
        self.assertNotIn(str(UUID(int=0)), log.getvalue())
        self.assertIn('"confirmed": ' + str(size), log.getvalue())
        return rc, batches

    def test_expanding(self):
        self.assertEqual(self.exercise(0), (0, []))
        self.assertEqual(self.exercise(201), (0, [100, 100, 1]))
        self.assertEqual(self.exercise(1, "missing"), (0, [1]))

    def test_refuse(self):
        for issue in ("drift", "wrong"):
            self.assertEqual(self.exercise(1, issue)[0], 1)

    def test_entry(self):
        for command, data in [("other", b"[]"), ("read-level-v1", b"[]"),
                              ("read-level-v1", b"x" * 8193), ("read-level-v1", b'[123]')]:
            result = subprocess.run([sys.executable, "-IB", root / "entry.py", "-c",
                                     "read-level-v1"], input=data, capture_output=True,
                                    env={"SSH_ORIGINAL_COMMAND": command})
            self.assertEqual((result.returncode, result.stdout), (2, b""))


if __name__ == "__main__":
    unittest.main()
