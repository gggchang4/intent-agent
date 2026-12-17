"""Offline tests for public trace normalisation."""

import json
import unittest
from tempfile import TemporaryDirectory
from pathlib import Path
from unittest.mock import patch

if __package__:
    from . import prepare, androidintent
else:
    import prepare, androidintent


class PublicTraces(unittest.TestCase):
    def test_android_actions_sorted_aligned_and_minimised(self):
        session = {"user_id": "42", "time": "20250701_120000", "app": "example"}
        steps = [{"id": "42_20250701_120000_" + str(i), "user_id": "42", "answer": label}
                 for i, label in enumerate(["open_app(private)", "type(private)", "finished()"])]
        users, info = androidintent.convert(steps[::-1], [session], [session])
        seq = users[0]["events"]
        self.assertEqual(info["events"], 3)
        self.assertEqual([e["y"] for e in seq], ["open_app", "type", "finished"])
        self.assertEqual(len(set(e["t"] for e in seq)), 1)
        self.assertEqual(users[0]["user"], prepare.token(session["user_id"]))
        self.assertNotIn("private", json.dumps(users))
        with self.assertRaises(ValueError):
            androidintent.convert(steps[::2], [session], [session])
        with self.assertRaises(ValueError):
            androidintent.convert(steps, [session], [dict(session, app="different")])

    def test_fingertip_chronology_and_fields(self):
        users, _ = prepare.fingertip(
            b"user_id,time,app,scenario,intentClass,intentDescription\n"
            b"person,19700102_000001,myapp,work,search,private\n"
            b"person,19700101_000001,myapp,home,read,private\n"
        )
        seq = users[0]["events"]
        self.assertEqual([e["t"] for e in seq], [1000, 86401000])
        self.assertEqual([e["s"] for e in seq], [0, 0])
        self.assertEqual(seq[0]["y"], prepare.token("read"))
        self.assertNotRegex(json.dumps(users), "person|myapp|home|read|search|private")

    def test_lsapp_boundaries_and_first_open(self):
        rows = [
            (0, "A"), (0, "A"), (1, "A"), (2, "B"), (3, "A"), (3, "B"),
            (4, "A"), (5, "Broken"), (6, "A"), (7, "A"), (8, "B"), (8, "Broken"),
            (9, "B"),
        ]
        users, _ = prepare.opened_apps(
            ("u", int(t >= 7), f"1970-01-01 00:00:{t:02d}", app, "Broken" if app == "Broken" else "Opened")
            for t, app in rows
        )
        self.assertEqual([(e["t"] // 1000, e["s"]) for e in users[0]["events"]],
                         [(0, 0), (2, 0), (4, 1), (6, 2), (7, 3), (9, 4)])

    def test_task_filter_preserves_true_adjacency(self):
        users, meta = prepare.task(
            b"User_id,Time,App_id,Task_ID\n"
            b"first,1970-01-01 00:00:01,a,1\n"
            b"first,01/01/1970 00:01,a,2\n"
            b"first,1970-01-01 00:01:11,b,3\n"
            b"first,1970-01-01 00:02:00,a,1\n"
            b"first,1970-01-01 00:02:01,,2\n"
            b"first,1970-01-01 00:02:02,a,1\n"
            b"first,1970-01-01 00:02:03,b,1\n"
            b"first,1970-01-03 00:02:03,b,3\n"
            b"second,1970-01-01 00:00:01,a,1\n"
        )
        self.assertEqual(meta["ambiguous_rows"], 2)
        self.assertEqual(meta["missing_rows"], 1)
        seq = users[0]["events"]
        self.assertEqual([a["s"] == b["s"] for a, b in zip(seq, seq[1:])], [False, False, True, True])
        self.assertEqual(seq[2]["y"], seq[3]["y"])
        self.assertNotEqual(seq[0]["y"], users[1]["events"][0]["y"])

    def test_rr_split_and_ties(self):
        name = b"trajectory_abc.csv.json"
        data = json.dumps([{"datetime": f"1970-01-01T00:00:0{t}", "event": "label", "app": "app"}
                           for t in (0, 1, 1, 2)]).encode()
        pins = {"ood": (1, prepare.digest(name), prepare.digest(data))}
        with patch.object(prepare, "RR", pins), patch.object(prepare, "get", side_effect=[name, data]):
            users, info = prepare.act2()
        self.assertEqual(users[0]["split"], "ood")
        self.assertEqual(info["splits"]["ood"]["ties"], 2)
        self.assertEqual(prepare.summary(users)["pairs"], 0)

    def test_cache_rejects_tampering(self):
        sha = prepare.digest(b"first")
        with TemporaryDirectory() as temp, patch.object(prepare, "CACHE", Path(temp)), \
                patch.object(prepare, "OUTPUT_SHA256", {"test": sha}):
            file = Path(temp) / "test.jsonl"
            file.write_bytes(b"first")
            self.assertTrue(prepare.valid_cache("test", {"sha256": sha}))
            file.write_bytes(b"edited")
            self.assertFalse(prepare.valid_cache("test", {"sha256": sha}))


if __name__ == "__main__":
    unittest.main()
