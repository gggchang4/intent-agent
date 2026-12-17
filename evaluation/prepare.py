"""Build chronological pseudonymised user traces from public datasets. No dependencies."""
import argparse
import csv
import hashlib
import io
import json
import re
import tarfile
import time
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta
from http.client import HTTPException
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.request import urlopen

MS = timedelta(milliseconds=1)
CACHE = Path(__file__).resolve().parent / "cache"
SOURCES = {
    "fingertip": (
        "https://raw.githubusercontent.com/tsinghua-fib-lab/FingerTip-20K/e73a4dac3bd13ea32b7836525ff074a69cb047ea/total.csv",
        "8fd0dc2150087fa949bdbbc2d1ca1848ec7dd7b9de6d841757ef25bc8495bd7d",
    ),
    "task": (
        "https://mobile-task-annotation.github.io/download_files/Logs_Info.csv",
        "9abb700e07fb560c3df311e23b022fe9b56ebe5f2e5cd9e761ab2b8a7efce4cf",
    ),
    "lsapp": (
        "https://raw.githubusercontent.com/aliannejadi/LSApp/c001713b5c9f56069d48ecb3128da53f0fdd9534/lsapp.tsv.gz",
        "12a1d2f673df5ef6c016e4523eef66214c6bd43781ab69d2dfb58b0a8fc800b3",
    ),
}
RR_ROOT = "npuNancy/Act2Intention"
RR_DIR = "a6cc115a3bc8b0a15a328a2a6d9f1be66b6a4e2f/data/trajectory/test/RR_test_"
# File count, SHA-256 of sorted names joined with LF, SHA-256 of their concatenated bytes.
RR = {
    "id": (80, "6653fb0585299c8155c0c22384eba75ed4de97d970ba80315df12f6728bfeaf2",
           "c0d7226f67bab7115e2fefc3c2dbec931940e2f8cdf9483d287bf81b4ae16ac2"),
    "ood": (10, "7095c717c2d5213829950ece20eadec22fcd703cf6f81caf2619920972b02875",
            "079d4ec1bd6204f584f35a7f9044deff52ef28d1cfe6006e0d4f97d871fa4941"),
}


def digest(data):
    return hashlib.sha256(data).hexdigest()


def token(value):
    if value is None or not str(value).strip():
        return None
    return digest(str(value).encode("utf-8"))[:12]


def get(url, expected=None):
    for attempt in range(4):
        try:
            with urlopen(url, timeout=50) as reply:
                data = reply.read(24_000_001)
            if len(data) > 24_000_000 or expected and digest(data) != expected:
                raise ValueError("Unexpected source size or SHA-256")
            return data
        except (OSError, HTTPException):
            if attempt == 3:
                raise
            time.sleep(2 ** attempt)


def rows(data):
    return csv.DictReader(io.StringIO(data.decode("utf-8-sig"), newline=""))


def trace(user, split=None):
    return {"user": token(user), "split": split, "events": []}


def event(stamp, label, app, session, context=None):
    # Encode wall time without applying the machine's time zone.
    t = (stamp.replace(tzinfo=None) - datetime(1970, 1, 1)) // MS
    return {"t": t, "y": token(label), "app": token(app), "s": session, "context": token(context)}


def fingertip(data):
    groups = defaultdict(list)
    for row in rows(data):
        stamp = datetime.strptime(row["time"], "%Y%m%d_%H%M%S")
        groups[row["user_id"]].append(event(stamp, row["intentClass"], row["app"], 0, row["scenario"]))
    return [dict(trace(user), events=sorted(seq, key=lambda e: e["t"])) for user, seq in groups.items()], {
        "rows": sum(map(len, groups.values()))
    }


def act2():
    users, info = [], {}
    for split, (size, name_sha, expected) in RR.items():
        page = f"https://github.com/{RR_ROOT}/tree/{RR_DIR}{split}"
        root = f"https://raw.githubusercontent.com/{RR_ROOT}/{RR_DIR}{split}/"
        names = sorted(set(re.findall(r"trajectory_[a-f0-9]+[.]csv[.]json", get(page).decode())))
        if len(names) != size or digest("\n".join(names).encode()) != name_sha:
            raise ValueError(f"Unexpected RR {split} file list")
        h = hashlib.sha256()
        total = ties = 0
        labels = set()
        with ThreadPoolExecutor(max_workers=6) as pool:
            for name, raw in zip(names, pool.map(get, [root + name for name in names])):
                h.update(raw)
                seq = json.loads(raw)
                total += len(seq)
                for row in seq:
                    row["stamp"] = datetime.fromisoformat(row["datetime"])
                counts = Counter(row["stamp"] for row in seq)
                user = trace(name, split)
                session = 0
                for row in sorted(seq, key=lambda row: row["stamp"]):
                    if counts[row["stamp"]] > 1:
                        session += 1
                        ties += 1
                        continue
                    labels.add(row["event"])
                    user["events"].append(event(row["stamp"], row["event"], row["app"], session,
                                                row.get("wifi_status")))
                users.append(user)
        if h.hexdigest() != expected:
            raise ValueError(f"Unexpected RR {split} SHA-256")
        info[split] = {"url": page, "sha256": h.hexdigest(), "users": size, "rows": total,
                       "events": total - ties, "ties": ties, "classes": len(labels)}
    return users, {"splits": info, "rows": sum(s["rows"] for s in info.values())}


def save(path, chunks):
    with NamedTemporaryFile(dir=path.parent, delete=False) as output:
        for chunk in chunks:
            output.write(chunk)
    Path(output.name).replace(path)


def encode(users):
    for user in sorted(users, key=lambda item: item["user"]):
        yield (json.dumps(user, separators=(",", ":")) + "\n").encode("utf-8")


def task(data):
    groups = defaultdict(list)
    for row in rows(data):
        short = "/" in row["Time"]
        stamp = datetime.strptime(row["Time"], "%d/%m/%Y %H:%M" if short else "%Y-%m-%d %H:%M:%S")
        groups[row["User_id"]].append((stamp, short, row["Task_ID"], row["App_id"]))
    users = []
    ambiguous = missing = 0
    for key, seq in groups.items():
        user = trace(key)
        times = Counter(r[0] for r in seq)
        minutes = Counter(r[0].replace(second=0) for r in seq)
        coarse = {r[0].replace(second=0) for r in seq if r[1]}
        session = 0
        for stamp, _, label, app in sorted(seq):
            minute = stamp.replace(second=0)
            if times[stamp] > 1 or (minute in coarse and minutes[minute] > 1):
                ambiguous += 1
                session += 1
            elif not app.strip() or not label.strip():
                missing += 1
                session += 1
            else:
                # Task identifiers are meaningful only within one participant's records.
                user["events"].append(event(stamp, key + "\0" + label, app, session))
        users.append(user)
    return users, {"rows": sum(map(len, groups.values())), "ambiguous_rows": ambiguous, "missing_rows": missing}


def lsapp(data):
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as archive:
        member = archive.getmember("lsapp.tsv")
        if not member.isfile() or member.size > 350_000_000:
            raise ValueError("Unexpected LSApp archive")
        with io.TextIOWrapper(archive.extractfile(member), encoding="utf-8") as stream:
            reader = csv.reader(stream, delimiter="\t")
            if next(reader) != ["user_id", "session_id", "timestamp", "app_name", "event_type"]:
                raise ValueError("Unexpected LSApp schema")
            return opened_apps(reader)


def opened_apps(reader):
    opened, broken = defaultdict(dict), defaultdict(set)
    segment = Counter()
    rows = count = ambiguous = 0
    for key, session, stamp, app, kind in reader:
        rows += 1
        if kind == "Broken":
            segment[key] += 1
            broken[key].add(stamp)
        elif kind == "Opened":
            count += 1
            item = ((session, segment[key]), app)
            by_time = opened[key]
            # Duplicates at one timestamp are fine only when both app and session match.
            if by_time.setdefault(stamp, item) != item:
                by_time[stamp] = None
    users = []
    for key, by_time in opened.items():
        user = trace(key)
        last_session = last_app = None
        session = -1
        for stamp, item in sorted(by_time.items()):
            if item is None or stamp in broken[key]:
                ambiguous += 1
                last_session = None
                continue
            current, app = item
            if current != last_session:
                session += 1
            elif app == last_app:
                continue
            user["events"].append(event(datetime.fromisoformat(stamp), app, app, session))
            last_session, last_app = current, app
        users.append(user)
    return users, {"rows": rows, "opened": count, "ambiguous_seconds": ambiguous}


def summary(users):
    ids, labels, apps = set(), set(), set()
    total = pairs = 0
    for user in users:
        key = user["user"]
        if not key or key in ids:
            raise ValueError("Missing or duplicate user")
        ids.add(key)
        last = None
        for item in user["events"]:
            if not item["y"] or last and (item["t"] <= last["t"] or item["s"] < last["s"]):
                raise ValueError("Invalid label or chronology")
            if last and item["s"] == last["s"]:
                pairs += 1
            labels.add(item["y"])
            if item["app"]:
                apps.add(item["app"])
            last = item
            total += 1
    return {"users": len(ids), "events": total, "classes": len(labels), "apps": len(apps), "pairs": pairs}


# Pin derived bytes as well as the raw inputs, so a local replay can run completely offline.
OUTPUT_SHA256 = {
    "act2": "510eea97c6996fe5cf4593782aaf0d4517263482265be2892edd552760dd4196",
    "fingertip": "03db03eecd3d9b4180a7344f8adb214b0f19820d746ed92ac8246e91302181f2",
    "lsapp": "0ba04a1db911cb960ab3fd4ed7bc340fbaacc0b926f8c8cdbebe1654daa4f6cb",
    "task": "f6ef8bede8f55600c0ab1f70e811eb9708bafb9a7f001b7e5ef3a294908d0334",
}


def prepare(name):
    if name == "act2":
        users, details = act2()
    else:
        url, expected = SOURCES[name]
        convert = {"fingertip": fingertip, "lsapp": lsapp, "task": task}[name]
        users, details = convert(get(url, expected))
        details["source"] = {"url": url, "sha256": expected}
    details.update(summary(users))
    data = b"".join(encode(users))
    details["sha256"] = digest(data)
    if details["sha256"] != OUTPUT_SHA256[name]:
        raise ValueError(f"{name}: normalised data changed")
    save(CACHE / f"{name}.jsonl", [data])
    return details


def valid_cache(name, entry):
    path = CACHE / f"{name}.jsonl"
    if not path.is_file() or entry.get("sha256") != OUTPUT_SHA256[name]:
        return False
    with path.open("rb") as data:
        return hashlib.file_digest(data, "sha256").hexdigest() == OUTPUT_SHA256[name]


def report(name, entry, mode):
    print(f"{name} ({mode})  users={entry['users']}  events={entry['events']}  pairs={entry['pairs']}", flush=True)


def main():
    if __package__:
        from . import androidintent
    else:
        import androidintent
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true", help="Verify all five local caches offline.")
    mode.add_argument("--refresh", action="store_true", help="Rebuild every dataset from source.")
    args = parser.parse_args()
    path = CACHE / "manifest.json"
    if args.refresh or not path.exists():
        entries = {}
    else:
        entries = json.loads(path.read_text(encoding="utf-8"))["datasets"]
    jobs = {}
    with ThreadPoolExecutor(max_workers=4) as pool:
        for name in OUTPUT_SHA256:
            if valid_cache(name, entries.get(name, {})):
                report(name, entries[name], "verified")
            elif args.check:
                raise SystemExit(f"Missing or invalid cache: {name}")
            else:
                jobs[pool.submit(prepare, name)] = name
        for job in as_completed(jobs):
            name = jobs[job]
            entries[name] = job.result()
            report(name, entries[name], "built")
            manifest = {"version": 1, "datasets": entries}
            save(path, [(json.dumps(manifest, sort_keys=True, indent=2) + "\n").encode()])
    path = CACHE / "androidintent-meta.json"
    payload = CACHE / "androidintent.jsonl"
    meta = json.loads(path.read_text(encoding="utf-8")) if path.is_file() else {}
    if (not args.refresh and payload.is_file() and meta.get("sha256") == androidintent.OUTPUT_SHA256
            and digest(payload.read_bytes()) == androidintent.OUTPUT_SHA256):
        status = "verified"
    elif args.check:
        raise SystemExit("Missing or invalid cache: androidintent")
    else:
        meta = androidintent.build(CACHE)
        status = "built"
    report("androidintent", {**meta, "pairs": meta["events"] - meta["sessions"]}, status)


if __name__ == "__main__":
    CACHE.mkdir(exist_ok=True)
    main()
