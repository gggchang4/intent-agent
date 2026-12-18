"""Rebuild Act2Intention RR test midpoints from the processed public release.

Actions are paired with AMEX foreground package observations. In each step
use only the text before ', to ' (the suffix is a VLM purpose estimate).
N, goal and category are for scoring or auditing only, never model inputs.
"""
import argparse
import hashlib
import io
import json
import re
import zipfile
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime

from prepare import CACHE, MS, RR, RR_DIR, RR_ROOT, digest, get, save, token

BASE = CACHE / "capability" / "act2"
FILE = r"trajectory_[a-f0-9]+[.]csv[.]json"
AMEX = ("https://huggingface.co/datasets/Yuxiang007/AMEX/resolve/"
        "17196b29c88dd48a7fb90ef9131bc5c7bf39f26e/AMEX/instruction_anno.zip")
AMEX_SHA = "673d89f1fee1b3be6ec8c3c380e24768265c04f0ece87d852ff185b05daa585a"

# RR.app can name an app not yet launched at the midpoint. Derive display
# names from the current foreground package alone, independent of RR labels.
APPS = {
    "bbc.mobile.news.ww": "BBC News", "bbc.mobile.sport.ww": "BBC Sports",
    "com.agoda.mobile.consumer": "agoda", "com.android.chrome": "Chrome",
    "com.android.documentsui": "Files", "com.android.launcher3": "Home",
    "com.bambuna.podcastaddict": "Podcast Addict", "com.booking": "Booking",
    "com.discord": "Discord", "com.ebay.mobile": "Ebay", "com.einnovation.temu": "TEMU",
    "com.espn.score_center": "ESPN", "com.etsy.android": "Etsy",
    "com.eventbrite.attendee": "Eventbrite", "com.feverup.fever": "Fever",
    "com.google.android.apps.magazines": "Google_News", "com.google.android.apps.maps": "Google Maps",
    "com.google.android.apps.nexuslauncher": "Home", "com.google.android.apps.tasks": "Google Tasks",
    "com.google.android.apps.youtube.music": "Youtube Music", "com.google.android.gm": "Gmail",
    "com.imdb.mobile": "IMDB", "com.microsoft.office.outlook": "Outlook",
    "com.microsoft.skydrive": "Onedrive", "com.microsoft.teams": "Teams",
    "com.microsoft.todos": "Microsoft To Do", "com.mindcandy.sleepstories": "Moshi Kids",
    "com.mixcloud.player": "MixCloud", "com.novelship.novelship": "Novelship",
    "com.particlenews.newsbreak": "newsbreak", "com.podcast.podcasts": "Podcast Player",
    "com.quora.android": "Quora", "com.reddit.frontpage": "Reddit", "com.sayweee.weee": "weee",
    "com.seatgeek.android": "SeatGeek", "com.sephora.digital": "Sephora", "com.spotify.music": "Spotify",
    "com.todaytix.TodayTix": "TodayTix", "com.wego.android": "Wego", "com.whatsapp": "WhatsApp",
    "com.yelp.android": "Yelp", "com.zumobi.msnbc": "NBC News", "com.zzkko": "SHEIN",
    "fm.castbox.audiobook.radio.podcast": "Castbox", "hk.ikea.android": "IKEA HK",
    "hko.MyObservatory_v1_0": "MyObservatory", "jp.gocro.smartnews.android": "SmartNews",
    "mnn.Android": "AP News", "musclebooster.workout.home.gym.abs.loseweight": "Muscle_Booster",
    "org.kman.AquaMail": "AquaMail", "org.readera": "Readera",
    "org.thoughtcrime.securesms": "Signal", "softin.my.fast.fitness": "F&B",
}


def amex(offline):
    """Index public metadata by frame ID. Never feed frame IDs or instructions to V8."""
    cache = BASE / "amex-instruction.zip"
    if not cache.is_file() and not offline:
        BASE.mkdir(parents=True, exist_ok=True)
        save(cache, [get(AMEX, AMEX_SHA)])
    data = cache.read_bytes()
    if digest(data) != AMEX_SHA:
        raise ValueError("AMEX archive SHA-256 mismatch")
    frames, episodes = {}, {}
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        for name in archive.namelist():
            if not name.endswith(".json"):
                continue
            episode = json.loads(archive.read(name))
            steps = episode["steps"]
            if steps[-1]["action"] != "TASK_COMPLETE" or len(steps) < 2:
                continue
            episodes[tuple(s["image_path"] for s in steps[:-1])] = episode
            for before, after in zip(steps, steps[1:]):
                if before["image_path"] in frames:
                    raise ValueError("Ambiguous AMEX frame ID")
                frames[before["image_path"]] = (before["package_name"], after["package_name"])
    return frames, episodes


def audit(row, episode, counts):
    """Only aggregate equivalence counts for the full paths. No image bytes are compared."""
    counts["matching_frame_sequences"] += 1
    counts["identical_instructions"] += int(row["intent"] == episode["instruction"])
    for s, ref in zip(row["steps"], episode["steps"][:-1], strict=True):
        kind = s["action"].split("[")[0]
        if (s["step_id"] != ref["step_id"] or
                ("TAP" if kind == "CLICK" else kind) != ref["action"]):
            raise ValueError("AMEX action type mismatch")
        counts["matching_action_types"] += 1
        if kind == "CLICK":
            if list(map(int, s["action"][6:-1].split(","))) != ref["touch_coord"]:
                raise ValueError("AMEX tap coordinate mismatch")
            counts["matching_taps"] += 1
        elif kind == "TYPE":
            counts["typing_actions"] += 1
            counts["identical_typed_text"] += int(s["action"][5:-1] == ref["type_text"])


def sources(split, offline):
    size, filenames_hash, expected = RR[split]
    folder = BASE / split
    page = f"https://github.com/{RR_ROOT}/tree/{RR_DIR}{split}"
    root = f"https://raw.githubusercontent.com/{RR_ROOT}/{RR_DIR}{split}/"
    names = sorted(p.name for p in folder.glob("*.csv.json") if re.fullmatch(FILE, p.name))
    if len(names) != size and not offline:
        names = sorted(set(re.findall(FILE, get(page).decode())))
    if len(names) != size or digest("\n".join(names).encode()) != filenames_hash:
        raise ValueError(f"Missing or inconsistent RR {split} source list")

    def read(name):
        file = folder / name
        if not file.is_file() and not offline:
            save(file, [get(root + name)])
        return file.read_bytes()

    folder.mkdir(parents=True, exist_ok=True)
    h = hashlib.sha256()
    with ThreadPoolExecutor(max_workers=6) as pool:
        for name, data in zip(names, pool.map(read, names)):
            h.update(data)
            yield token(name), json.loads(data)
    if h.hexdigest() != expected:
        raise ValueError(f"RR {split} SHA-256 mismatch")


def midpoint(half, frames):
    # Only pre/post package observations for actions already executed.
    before = [frames[s["image_path"]][0] for s in half]
    current = frames[half[-1]["image_path"]][1]
    return dict(app=APPS[current], packageName=current, prefixPackages=before,
                steps=[s["action_description"] for s in half],
                rawActions=[s["action"] for s in half])


def build(offline):
    """Return deterministic JSONL bytes and aggregate-only audit data."""
    frames, episodes = amex(offline)
    users, goals = {}, set()
    paths = {split: Counter() for split in RR}
    by_action = defaultdict(set)
    by_split = {}
    lines = []
    for split in RR:
        counts = Counter()
        count = short = actions = shown = 0
        for user, rows in sources(split, offline):
            if user in users:
                raise ValueError("Duplicate user across RR splits")
            users[user] = dict(split=split, segments=len(rows))
            last = None
            for seq, row in enumerate(sorted(rows, key=lambda r: r["datetime"]), 1):
                stamp = datetime.fromisoformat(row["datetime"])
                t = (stamp - datetime(1970, 1, 1)) // MS
                if last is not None and last >= t:
                    raise ValueError("Ambiguous segment order")
                last = t
                steps = row["steps"]
                if not row["intent"].strip() or not row["app"].strip():
                    raise ValueError("Missing goal or app")
                for i, step in enumerate(steps, 1):
                    if (step["step_id"] != i or not step["action"].strip()
                            or step["action_description"].count(", to ") != 1):
                        raise ValueError("Unexpected RR step ordering or schema")
                if len(steps) < 2:
                    short += 1
                    continue
                visible = midpoint(steps[:len(steps) // 2], frames)
                item = dict(user=user, split=split, seq=seq, t=t, **visible,
                            N=len(steps), category=row["event"], goal=row["intent"])
                lines.append(json.dumps(item, ensure_ascii=False, separators=(",", ":")) + "\n")
                # Full trajectories are used only to measure duplication, never for input.
                goals.add(row["intent"])
                by_action[tuple(s["action"] for s in steps)].add(user)
                key = tuple(s["image_path"] for s in steps)
                paths[split][key] += 1
                audit(row, episodes[key], counts)
                counts["midpoint_home"] += int(item["app"] == "Home")
                counts["midpoint_app_differs"] += int(item["app"] != row["app"])
                count += 1
                actions += len(steps)
                shown += len(item["steps"])
        by_split[split] = dict(users=RR[split][0], midpoints=count, short=short, amex=counts,
                               actions=actions, prefix_actions=shown, sha256=RR[split][2],
                               distinct_frame_sequences=len(paths[split]))
    payload = "".join(lines).encode()
    meta = dict(source=f"{RR_ROOT}/{RR_DIR}", splits=by_split, users=users, sha256=digest(payload),
                amex_source=AMEX, amex_sha256=AMEX_SHA,
                distinct_goals=len(goals), distinct_image_sequences=len(paths["id"] | paths["ood"]),
                ood_rows_also_in_id=sum(n for k, n in paths["ood"].items() if k in paths["id"]),
                distinct_action_sequences=len(by_action),
                multi_user_action_sequences=sum(len(ids) > 1 for ids in by_action.values()),
                cross_split_action_sequences=sum(len({users[u]["split"] for u in ids}) > 1
                                                 for ids in by_action.values()))
    return payload, meta


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Verify raw and derived caches offline")
    args = parser.parse_args()
    payload, meta = build(args.check)
    outputs = {"midpoints.jsonl": payload,
               "manifest.json": (json.dumps(meta, indent=2, sort_keys=True) + "\n").encode()}
    for name, data in outputs.items():
        path = BASE / name
        if args.check:
            if path.read_bytes() != data:
                raise ValueError(f"Inconsistent cache: {name}")
        else:
            save(path, [data])
    print(json.dumps({k: v for k, v in meta.items() if k != "users"}, indent=2))
