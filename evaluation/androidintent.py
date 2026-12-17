"""AndroidIntent 的操作序列。只缓存匿名会话和动作种类。"""

import csv
import hashlib
import io
import json
import re
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path
from urllib.request import urlopen


CACHE = Path(__file__).resolve().parent / "cache"
OUTPUT_SHA256 = "c6d9bf2733cb91f3afc1596b3cf9d05022322448be6a8cbc84c87756091e14dd"
BASE = ("https://raw.githubusercontent.com/iLearn-Lab/ACL26-PersonalAlign/"
        "fa299488c031b9aa861f801756305c3376ef1c48/data/personal_execution/")
SOURCES = {
    "steps": (BASE + "personal_execution.json",
              "7940e56bbec5a011e6b95e5a88e1cdea348ded9c6bf0394a4d172ebd492c6dbf"),
    "sessions": (BASE + "personal_samples.json",
                 "4691b4b93657332ce4b3c07dbf7aa27546caa4329a46315d97a4b23b18709d8b"),
    "fingertip": ("https://raw.githubusercontent.com/tsinghua-fib-lab/FingerTip-20K/"
                  "e73a4dac3bd13ea32b7836525ff074a69cb047ea/total.csv",
                  "8fd0dc2150087fa949bdbbc2d1ca1848ec7dd7b9de6d841757ef25bc8495bd7d"),
}
ACTIONS = {"open_app", "click", "scroll", "type", "long_click", "wait",
           "press_back", "press_home", "press_recent", "finished"}


def fetch(source):
    url, expected = SOURCES[source]
    with urlopen(url, timeout=45) as response:
        data = response.read()
    if hashlib.sha256(data).hexdigest() != expected:
        raise ValueError(f"Unexpected {source} SHA-256")
    return data


def token(value):
    # 与 FingerTip 共用哈希，两个评测任务必须按同一用户划分。
    return hashlib.sha256(str(value).encode("utf-8")).hexdigest()[:12]


def action(answer):
    text = answer.strip()
    if text.startswith("```json") and text.endswith("```"):
        # 有一条 type 使用 JSON 表示。不要读取输入参数。
        label = json.loads(text[7:-3])["action"]
    else:
        label = text.partition("(")[0]
    if label not in ACTIONS:
        raise ValueError("Unexpected action")
    return label


def session_apps(rows):
    apps = {}
    for row in rows:
        key = str(row["user_id"]), row["time"]
        if key in apps:
            raise ValueError("Duplicate session")
        apps[key] = row["app"]
    return apps


def convert(steps, sessions, fingertip):
    apps = session_apps(sessions)
    reference = session_apps(fingertip)
    if any(reference.get(key) != app or not app for key, app in apps.items()):
        raise ValueError("FingerTip user, time or app mismatch")
    sequences = defaultdict(list)
    for row in steps:
        match = re.fullmatch(r"(\d+)_(\d{8}_\d{6})_(\d+)", row["id"])
        if not match or str(row["user_id"]) != match[1]:
            raise ValueError("Invalid AndroidIntent step ID")
        sequences[match[1], match[2]].append((int(match[3]), action(row["answer"])))
    if sequences.keys() != apps.keys():
        raise ValueError("Missing AndroidIntent sessions")

    users = defaultdict(list)
    counts = Counter()
    for (uid, stamp), sequence in sorted(sequences.items()):
        # 数据只有轨迹时间，UTC 作为统一编码，步内顺序仅依赖数组下标。
        dt = datetime.strptime(stamp, "%Y%m%d_%H%M%S").replace(tzinfo=timezone.utc)
        t = int(dt.timestamp()) * 1000
        sid = token(f"{uid}_{stamp}")
        app = token(apps[uid, stamp])  # 任务应用，非每步的前台窗口
        sequence.sort()
        if sequence[0][1] != "open_app" or sequence[-1][1] != "finished":
            raise ValueError("Incomplete AndroidIntent session")
        for expected, (step, label) in enumerate(sequence):
            if step != expected:
                raise ValueError("Missing or duplicate step")
            users[uid].append({"t": t, "y": label, "app": app, "s": sid, "context": None})
            counts[label] += 1
    rows = [{"user": token(uid), "split": None, "events": events} for uid, events in users.items()]
    meta = {"users": len(rows), "sessions": len(sequences), "events": sum(counts.values()),
            "apps": len(set(apps.values())), "actions": dict(sorted(counts.items())),
            "fingertip_matched_sessions": len(apps)}
    return rows, meta


def build(cache=CACHE):
    rows, meta = convert(json.loads(fetch("steps")), json.loads(fetch("sessions")),
                         csv.DictReader(io.StringIO(fetch("fingertip").decode("utf-8-sig"))))
    payload = "".join(json.dumps(r, separators=(",", ":")) + "\n" for r in rows).encode("utf-8")
    meta["sources"] = {key: {"url": url, "sha256": digest} for key, (url, digest) in SOURCES.items()}
    meta["sha256"] = hashlib.sha256(payload).hexdigest()
    if meta["sha256"] != OUTPUT_SHA256:
        raise ValueError("AndroidIntent: normalised data changed")
    meta["timestamp"] = "session time, UTC encoding, no per-step durations"
    meta["app"] = "session task app"
    cache = Path(cache)
    cache.mkdir(parents=True, exist_ok=True)
    (cache / "androidintent.jsonl").write_bytes(payload)
    (cache / "androidintent-meta.json").write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
    return meta


if __name__ == "__main__":
    print(json.dumps(build(), indent=2))
