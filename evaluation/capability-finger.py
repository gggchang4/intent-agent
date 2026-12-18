"""FingerTip x AndroidIntent action-only diagnostic without XML.

Only steps and rawActions are model observations. N and the FingerTip user's
original self-report (goal) are for auditing and scoring. No survey app,
scenario, auto-class, task instruction, vague instruction or image is input.
"""
import argparse
import json
import re
from collections import Counter, defaultdict
from datetime import datetime

import androidintent as android
import prepare

BASE = prepare.CACHE / "capability" / "finger"
MANIFEST_SHA = "f131c7b7724926ee33cf397057ff9a60c02d801b9320d09a922324cbb7e6e24b"
SIMPLE = {"wait": "等待", "press_back": "按返回键", "press_home": "按主页键",
          "press_recent": "打开最近任务"}
DIRECTION = {"up": "上", "down": "下", "left": "左", "right": "右"}


def describe(answer):
    """Parse a completed GUI action without executing its Python-like syntax."""
    verb = android.action(answer)
    if verb in SIMPLE:
        return verb, SIMPLE[verb]
    if verb == "scroll":
        direction = re.search(r"direction='(\w+)'", answer)[1]
        return verb, "向" + DIRECTION[direction] + "滚动"
    if verb not in ("click", "long_click", "type"):
        raise ValueError("Unexpected action inside episode")
    title = {"click": "点击", "long_click": "长按", "type": "输入"}[verb]
    # One click ends with an extra ')' and some strings contain apostrophes.
    field = "text" if verb == "type" else "content"
    match = re.search(field + r"='(.*)'\)\)?;?$", answer)
    if not match:
        raise ValueError("Invalid GUI action text")
    value = match[1].strip()
    return verb, title + ("「" + value + "」" if value else "")


def midpoint(key, sequence):
    # android.convert has already validated step IDs, open_app and finished.
    # All open_app records share a placeholder desktop. The terminal marker
    # also describes the benchmark protocol, not an observed user operation.
    if sequence[0]["img_path"] != "./samples/desktop.jpg":
        raise ValueError("Unexpected initial screen")
    stamps = []
    for step in sequence[1:]:
        path = step["img_path"]
        if f"/{key[0]}/{key[1]}/" not in path:
            raise ValueError("Mismatched source episode")
        stamps.append(int(re.search(r"/(\d+)\.jpg$", path)[1]))
    if any(a >= b for a, b in zip(stamps, stamps[1:])):
        return None  # Step index and observation order conflict. Never reorder.
    n = len(sequence) - 2
    visible = [describe(step["answer"]) for step in sequence[1:1 + n // 2]]
    return dict(app=None, steps=[desc for _, desc in visible],
                rawActions=[kind for kind, _ in visible], N=n)


def build():
    raw = {name: prepare.get(*src) for name, src in android.SOURCES.items()}
    rows = list(prepare.rows(raw["fingertip"]))
    reference = {(r["user_id"], r["time"]): r for r in rows}
    sessions = json.loads(raw["sessions"])
    actions = json.loads(raw["steps"])
    # Validate all 775 (user, time, app) joins and the contiguous action index.
    _, stats = android.convert(actions, sessions, rows)
    mismatches = Counter()
    for row in sessions:
        target = reference[str(row["user_id"]), row["time"]]
        mismatches["description"] += row["originalInstruction"] != target["intentDescription"]
        mismatches["class"] += row["intentClass"] != target["intentClass"]
    episodes = defaultdict(dict)
    for step in actions:
        uid, suffix = step["id"].split("_", 1)
        stamp, index = suffix.rsplit("_", 1)
        episodes[uid, stamp][int(index)] = step

    # Use all original FingerTip users, including the one missing in AndroidIntent.
    # This reproduces evaluation/benchmark.mjs assign('fingertip', ...).
    users = sorted({prepare.token(uid) for uid, _ in reference},
                   key=lambda uid: prepare.digest(("agent1/" + uid).encode()))
    split = {u: "train" if i < round(.6 * len(users)) else "dev" if i < round(.8 * len(users))
             else "test" for i, u in enumerate(users)}
    counts = {u: Counter() for u in users}
    output = []
    for key, sequence in sorted(episodes.items()):
        uid, stamp = key
        user = prepare.token(uid)
        counts[user]["episodes"] += 1
        prefix = midpoint(key, [sequence[i] for i in range(len(sequence))])
        if prefix is None:
            counts[user]["timestamp_conflicts"] += 1
            continue
        stamp = datetime.strptime(stamp, "%Y%m%d_%H%M%S")
        t = (stamp - datetime(1970, 1, 1)) // prepare.MS
        output.append(dict(user=user, split=split[user], seq=counts[user]["episodes"], t=t,
                           **prefix, goal=reference[key]["intentDescription"]))
        counts[user]["short" if prefix["N"] < 2 else "midpoints"] += 1
        counts[user]["prefix_actions"] += len(prefix["steps"])
        counts[user]["prefix_over_32"] += len(prefix["steps"]) > 32

    by_split = {}
    for part in ("train", "dev", "test"):
        group = [counts[u] for u in users if split[u] == part]
        by_split[part] = dict(users=len(group), users_with_episodes=sum(bool(c) for c in group),
                              users_with_midpoints=sum(c["midpoints"] > 0 for c in group),
                              **sum(group, Counter()))
    payload = "".join(json.dumps(r, ensure_ascii=False, separators=(",", ":")) + "\n"
                      for r in output).encode()
    meta = dict(sources=android.SOURCES, sha256=prepare.digest(payload), splits=by_split,
                rows=len(rows), self_reports=sum(bool(r["intentDescription"].strip()) for r in rows),
                distinct_reports=len({r["intentDescription"].strip() for r in rows}),
                auto_classes=len({r["intentClass"] for r in rows}),
                joined=stats["sessions"], action_rows=stats["events"],
                join_label_mismatches=mismatches, users=counts)
    return payload, meta


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Verify the derived cache offline")
    args = parser.parse_args()
    if args.check:
        data = (BASE / "midpoints.jsonl").read_bytes()
        metadata = (BASE / "manifest.json").read_bytes()
        manifest = json.loads(metadata)
    else:
        data, manifest = build()
        metadata = (json.dumps(manifest, indent=2, sort_keys=True) + "\n").encode()
    if prepare.digest(metadata) != MANIFEST_SHA or prepare.digest(data) != manifest["sha256"]:
        raise ValueError("FingerTip diagnostic changed")
    if not args.check:
        BASE.mkdir(parents=True, exist_ok=True)
        prepare.save(BASE / "midpoints.jsonl", [data])
        prepare.save(BASE / "manifest.json", [metadata])
    print(json.dumps({k: v for k, v in manifest.items() if k not in ("users", "sources")}, indent=2))
