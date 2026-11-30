#!/usr/bin/env python3
"""Multi-platform short-video publishing engine.

Decouples video production from distribution via a file-locked publishing pool,
per-account singleton runners, fixed daily/weekend slot scheduling, native cloud
batch scheduling (for platforms with short web sessions like WeChat Channels)
and low-stock alerts.

Commands:
  publisher.py init                                   Create config.json template
  publisher.py check                                  Check config, browser bridge and profiles
  publisher.py add <video> --title T [options]        Add a rendered video to pool & kick runners
  publisher.py list                                   Show pending items & low-stock status
  publisher.py status [--json]                        Show per-account queue summary
  publisher.py run <account>                          Run singleton publisher loop for one account
  publisher.py schedule <account> [--dry]             Batch-schedule all pending items via native scheduler
  publisher.py kick                                   Ensure all accounts with pending tasks are running
  publisher.py dry <account> <item_id>                Fill forms without clicking publish
  publisher.py retry <account> <item_id>              Reset a stuck item to pending & kick runner
"""
from __future__ import annotations

import argparse
import datetime
import fcntl
import json
import os
import pathlib
import random
import shutil
import subprocess
import sys
import time
from typing import Any

SUPPORTED_PLATFORMS = ("douyin", "kuaishou", "xiaohongshu", "bilibili", "shipinhao")
DEFAULT_NEEDS_HUMAN = ("登录", "扫码", "短信", "验证码", "身份验证", "滑块", "人机验证", "风险", "风控", "受限")
PLAT_DIR = pathlib.Path(__file__).resolve().parent / "platforms"
EXAMPLE_CFG = pathlib.Path(__file__).resolve().parent / "examples" / "config.example.json"


def get_home() -> pathlib.Path:
    return pathlib.Path(os.environ.get("PUBLISH_HOME", "~/.multi-platform-publisher")).expanduser()


def paths() -> dict[str, pathlib.Path]:
    h = get_home()
    return {
        "home": h,
        "cfg": h / "config.json",
        "pool": h / "pool.json",
        "pool_lock": h / "pool.lock",
        "pdir": h / "pool",
        "logs": h / "logs",
        "state": h / "state",
    }


def load_cfg() -> dict[str, Any]:
    p = paths()["cfg"]
    if not p.exists():
        sys.exit(f"Config not found at {p}. Run `{sys.argv[0]} init` first.")
    return json.loads(p.read_text(encoding="utf-8"))


class LockedPool:
    def __enter__(self) -> dict[str, Any]:
        ps = paths()
        ps["home"].mkdir(parents=True, exist_ok=True)
        self._lock = open(ps["pool_lock"], "w")
        fcntl.flock(self._lock, fcntl.LOCK_EX)
        self.data = json.loads(ps["pool"].read_text(encoding="utf-8")) if ps["pool"].exists() else {"items": [], "last": {}}
        return self.data

    def __exit__(self, *args: Any) -> None:
        ps = paths()
        tmp = ps["pool"].with_suffix(".tmp")
        tmp.write_text(json.dumps(self.data, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(ps["pool"])
        self._lock.close()


def peek_pool() -> dict[str, Any]:
    p = paths()["pool"]
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else {"items": [], "last": {}}


def day_slots(acc_cfg: dict[str, Any], d: datetime.date) -> list[str]:
    slots = list(acc_cfg.get("slots") or [])
    extra = acc_cfg.get("weekend_extra")
    extra_days = set(acc_cfg.get("extra_weekdays", [5, 6]))
    if extra and d.weekday() in extra_days:
        slots.append(extra)
    return sorted(slots)


def next_slot(
    acc_cfg: dict[str, Any],
    last_ts: float = 0.0,
    jitter_min: int = 15,
    now_dt: datetime.datetime | None = None,
    rng: random.Random | None = None,
) -> float:
    now_dt = now_dt or datetime.datetime.now()
    now_ts = now_dt.timestamp()
    rng = rng or random
    if not acc_cfg.get("slots"):
        return now_ts
    for day_offset in range(8):
        d = (now_dt + datetime.timedelta(days=day_offset)).date()
        for hm in day_slots(acc_cfg, d):
            h, m = map(int, hm.split(":"))
            slot_ts = datetime.datetime.combine(d, datetime.time(h, m)).timestamp()
            if slot_ts < now_ts - 20 * 60:
                continue
            if last_ts and last_ts >= slot_ts - 60:
                continue
            jitter = rng.randint(0, max(0, jitter_min) * 60) if jitter_min > 0 else 0
            return max(slot_ts + jitter, now_ts)
    return now_ts + 3600


def upcoming_schedule_times(
    acc_cfg: dict[str, Any],
    count: int,
    after: datetime.datetime,
    taken: set[str] | None = None,
) -> list[datetime.datetime]:
    """Compute the earliest `count` future slots strictly after `after`, skipping already taken slots."""
    taken = set(taken or ())
    out: list[datetime.datetime] = []
    day = after.date()
    while len(out) < count:
        for hm in day_slots(acc_cfg, day):
            h, m = map(int, hm.split(":"))
            dt = datetime.datetime.combine(day, datetime.time(h, m))
            if dt > after and dt.strftime("%Y-%m-%d %H:%M") not in taken and len(out) < count:
                out.append(dt)
        day += datetime.timedelta(days=1)
    return out


def needs_human(reason: str, cfg: dict[str, Any]) -> bool:
    kws = cfg.get("needs_human_keywords") or DEFAULT_NEEDS_HUMAN
    return any(k in (reason or "") for k in kws)


def notify(text: str, cfg: dict[str, Any], urgent: bool = False) -> bool:
    cmd = cfg.get("notify_cmd") or []
    if not cmd:
        return True
    env = {**os.environ, "PUBLISH_URGENT": "1" if urgent else "0"}
    try:
        r = subprocess.run([*cmd, text], capture_output=True, text=True, timeout=60, env=env)
        if r.returncode != 0:
            log_dir = paths()["logs"]
            log_dir.mkdir(parents=True, exist_ok=True)
            with open(log_dir / "notify-failed.log", "a", encoding="utf-8") as f:
                f.write(f"{datetime.datetime.now():%Y-%m-%d %H:%M:%S} rc={r.returncode} {text}\n  {(r.stdout + r.stderr).strip()[:400]}\n")
            return False
        return True
    except Exception as exc:
        log_dir = paths()["logs"]
        log_dir.mkdir(parents=True, exist_ok=True)
        with open(log_dir / "notify-failed.log", "a", encoding="utf-8") as f:
            f.write(f"{datetime.datetime.now():%Y-%m-%d %H:%M:%S} exc={exc} {text}\n")
        return False


def build_script_args(acc: str, acc_cfg: dict[str, Any], item: dict[str, Any], dry: bool = False, at: str | None = None) -> dict[str, Any]:
    plat = acc_cfg["platform"]
    override = item.get("overrides", {}).get(plat) or {}
    args: dict[str, Any] = {
        "space": acc,
        "file": item["file"],
        "title": override.get("title") or item["title"],
        "desc": override.get("desc") if override.get("desc") is not None else item["desc"],
        "tags": override.get("tags") if override.get("tags") is not None else item["tags"],
        "screenshot_dir": str(paths()["logs"]),
    }
    for k, v in acc_cfg.items():
        if k not in ("platform", "slots", "weekend_extra", "extra_weekdays", "mode") and v not in (None, ""):
            args[k] = v
    if dry:
        args["dry"] = True
    if at:
        args["at"] = at
    return args


def run_script(acc: str, item: dict[str, Any], cfg: dict[str, Any], dry: bool = False, at: str | None = None) -> dict[str, Any]:
    acc_cfg = cfg["accounts"][acc]
    plat = acc_cfg["platform"]
    assert plat in SUPPORTED_PLATFORMS, f"Unsupported platform: {plat}"
    args = build_script_args(acc, acc_cfg, item, dry=dry, at=at)
    code = (
        (PLAT_DIR / "_human.js").read_text(encoding="utf-8")
        + "\n"
        + (PLAT_DIR / "_shadow.js").read_text(encoding="utf-8")
        + f"\nconst ARGS = {json.dumps(args, ensure_ascii=False)};\n"
        + (PLAT_DIR / f"{plat}.js").read_text(encoding="utf-8")
    )
    browser_cmd = cfg.get("browser_cmd") or ["ego-browser", "nodejs"]
    r = subprocess.run(browser_cmd, input=code, capture_output=True, text=True, timeout=1800)
    out = r.stdout + r.stderr
    log_dir = paths()["logs"]
    log_dir.mkdir(parents=True, exist_ok=True)
    log_file = log_dir / f"{datetime.datetime.now():%Y%m%d-%H%M%S}-{plat}-{acc}.log"
    log_file.write_text(out, encoding="utf-8")
    for line in out.splitlines():
        if line.startswith("@@RESULT "):
            return {**json.loads(line[9:]), "log": str(log_file)}
    return {"ok": False, "reason": "脚本未输出 @@RESULT", "tail": out[-600:], "log": str(log_file)}


def count_remaining(pool: dict[str, Any], acc: str, now_dt: datetime.datetime | None = None) -> int:
    now_dt = now_dt or datetime.datetime.now()
    n = 0
    for it in pool.get("items", []):
        st = it.get("status", {}).get(acc)
        if st == "待发":
            n += 1
        elif st == "已排定时":
            at = (it.get("result", {}).get(acc) or {}).get("scheduled")
            if at and datetime.datetime.strptime(at, "%Y-%m-%d %H:%M") > now_dt:
                n += 1
    return n


def check_low_water(pool: dict[str, Any], cfg: dict[str, Any]) -> None:
    low_water = int(cfg.get("low_water", 2))
    if low_water <= 0:
        return
    counts = {acc: count_remaining(pool, acc) for acc in cfg["accounts"]}
    if not counts or min(counts.values()) >= low_water:
        return
    now = datetime.datetime.now()
    if now.hour < 9 or now.hour >= 22:
        return
    state_dir = paths()["state"]
    state_dir.mkdir(parents=True, exist_ok=True)
    stf = state_dir / "low-water.json"
    st = json.loads(stf.read_text(encoding="utf-8")) if stf.exists() else {}
    if st.get("last") and now - datetime.datetime.fromisoformat(st["last"]) < datetime.timedelta(hours=20):
        return
    summary = ", ".join(f"{a}:{n}" for a, n in counts.items())
    notify(f"Low stock alert: minimum remaining queue is {min(counts.values())} (< {low_water}). Breakdown: {summary}", cfg, urgent=True)
    st["last"] = now.isoformat(timespec="minutes")
    stf.write_text(json.dumps(st, ensure_ascii=False, indent=2), encoding="utf-8")


def kick(cfg: dict[str, Any]) -> None:
    log_dir = paths()["logs"]
    log_dir.mkdir(parents=True, exist_ok=True)
    for acc in cfg["accounts"]:
        log = open(log_dir / f"runner-{acc}.log", "a", encoding="utf-8")
        subprocess.Popen([sys.executable, __file__, "run", acc], stdout=log, stderr=log, start_new_session=True)


def nap_interruptible(acc: str, seconds: float) -> None:
    """Sleep in 15s chunks; wake immediately if `<home>/state/<acc>.now` appears."""
    end = time.time() + seconds
    flag = paths()["state"] / f"{acc}.now"
    while time.time() < end:
        if flag.exists():
            flag.unlink(missing_ok=True)
            print(f"[{acc}] immediate publish signal received", flush=True)
            return
        time.sleep(min(15.0, max(0.0, end - time.time())))


def cmd_init() -> None:
    ps = paths()
    ps["home"].mkdir(parents=True, exist_ok=True)
    if ps["cfg"].exists():
        print(f"Config already exists: {ps['cfg']}")
        return
    ps["cfg"].write_text(EXAMPLE_CFG.read_text(encoding="utf-8"), encoding="utf-8")
    print(f"Created config template at {ps['cfg']}. Edit accounts, profiles, and slots before running.")


def cmd_add(a: argparse.Namespace) -> None:
    cfg = load_cfg()
    src = pathlib.Path(a.file).expanduser().resolve()
    assert src.exists(), f"Video file not found: {src}"
    accs = list(cfg["accounts"])
    only = [x.strip() for x in a.only.split(",") if x.strip()] if a.only else accs
    bad = set(only) - set(accs)
    assert not bad, f"Unknown accounts in --only: {bad}"

    with LockedPool() as pool:
        today = datetime.date.today().isoformat()
        n = sum(1 for i in pool["items"] if i["id"].startswith(today)) + 1
        iid = f"{today}-{n:02d}"
        pdir = paths()["pdir"]
        pdir.mkdir(parents=True, exist_ok=True)
        dst = pdir / f"{iid}{src.suffix}"
        shutil.copy2(src, dst)
        overrides: dict[str, Any] = {}
        if a.wx_title or a.wx_desc or a.wx_tags:
            overrides["shipinhao"] = {
                "title": a.wx_title or a.title,
                "desc": a.wx_desc if a.wx_desc is not None else a.desc,
                "tags": [t.strip() for t in (a.wx_tags or a.tags).split(",") if t.strip()],
            }
        pool["items"].append(
            {
                "id": iid,
                "file": str(dst),
                "title": a.title,
                "desc": a.desc,
                "tags": [t.strip() for t in a.tags.split(",") if t.strip()],
                "overrides": overrides,
                "note": a.note,
                "added": datetime.datetime.now().isoformat(timespec="seconds"),
                "status": {acc: "待发" for acc in only},
            }
        )
    print(f"Added {iid} 「{a.title}」 -> {', '.join(only)}")
    if not a.no_kick:
        kick(cfg)


def cmd_list() -> None:
    cfg = load_cfg()
    pool = peek_pool()
    active = 0
    for it in pool["items"]:
        st = it["status"]
        if all(v in ("已发", "已排定时") for v in st.values()):
            continue
        active += 1
        print(f"{it['id']}  {it['title']}  " + "  ".join(f"{k}:{v}" for k, v in st.items()))
    print(f"Active: {active} | Fully published/scheduled: {len(pool['items']) - active}")
    low = min((count_remaining(pool, acc) for acc in cfg["accounts"]), default=0)
    if low < int(cfg.get("low_water", 2)):
        print(f"WARNING: lowest account queue has only {low} item(s) remaining.")


def cmd_status(as_json: bool = False) -> None:
    cfg = load_cfg()
    pool = peek_pool()
    rows = {}
    for acc, acfg in cfg["accounts"].items():
        pending = sum(1 for i in pool["items"] if i["status"].get(acc) == "待发")
        scheduled = sum(1 for i in pool["items"] if i["status"].get(acc) == "已排定时")
        done = sum(1 for i in pool["items"] if i["status"].get(acc) == "已发")
        stuck = sum(1 for i in pool["items"] if i["status"].get(acc) == "卡住")
        rows[acc] = {"platform": acfg["platform"], "pending": pending, "scheduled": scheduled, "done": done, "stuck": stuck}
    if as_json:
        print(json.dumps(rows, ensure_ascii=False, indent=2))
    else:
        for acc, r in rows.items():
            print(f"{acc:<20} ({r['platform']:<11})  pending={r['pending']}  scheduled={r['scheduled']}  done={r['done']}  stuck={r['stuck']}")


def cmd_schedule(acc: str, dry: bool = False) -> None:
    """Batch-schedule all pending items via the platform's native scheduled-publish picker."""
    cfg = load_cfg()
    assert acc in cfg["accounts"], f"Unknown account: {acc}"
    acc_cfg = cfg["accounts"][acc]
    ps = paths()
    ps["state"].mkdir(parents=True, exist_ok=True)
    lock = open(ps["state"] / f"run-{acc}.lock", "w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        print(f"[{acc}] runner already active, exiting.")
        return

    pool = peek_pool()
    pending = [i for i in pool["items"] if i["status"].get(acc) == "待发"]
    if not pending:
        print(f"[{acc}] no pending items to schedule.")
        return

    taken = {
        (i.get("result", {}).get(acc) or {}).get("scheduled")
        for i in pool["items"]
        if i["status"].get(acc) == "已排定时"
    }
    taken.discard(None)
    after = datetime.datetime.now() + datetime.timedelta(minutes=50)
    times = upcoming_schedule_times(acc_cfg, len(pending), after, taken)

    scheduled_ok: list[tuple[str, str]] = []
    for item, dt in zip(pending, times):
        at_s = dt.strftime("%Y-%m-%d %H:%M")
        print(f"[{acc}] scheduling {at_s} 「{item['title']}」", flush=True)
        res = run_script(acc, item, cfg, dry=dry, at=at_s)
        if dry:
            print(json.dumps(res, ensure_ascii=False))
            return
        with LockedPool() as p:
            it = next(i for i in p["items"] if i["id"] == item["id"])
            it.setdefault("result", {})[acc] = res
            if res.get("ok"):
                it["status"][acc] = "已排定时" if res.get("scheduled") else "已发"
                p.setdefault("last", {})[acc] = max(p.get("last", {}).get(acc, 0), dt.timestamp())
            else:
                it["status"][acc] = "卡住"
        if not res.get("ok"):
            reason = res.get("reason", "unknown error")
            notify(f"[{acc}] scheduling 「{item['title']}」 stopped: {reason}", cfg, urgent=True)
            break
        scheduled_ok.append((at_s, item["title"]))
        time.sleep(random.randint(60, 180))

    if scheduled_ok:
        lines = "\n".join(f"- {t}  {title}" for t, title in scheduled_ok)
        notify(f"[{acc}] batch-scheduled {len(scheduled_ok)} video(s):\n{lines}", cfg)
        check_low_water(peek_pool(), cfg)


def cmd_run(acc: str) -> None:
    cfg = load_cfg()
    assert acc in cfg["accounts"], f"Unknown account: {acc}"
    acc_cfg = cfg["accounts"][acc]
    if acc_cfg.get("mode") == "schedule":
        return cmd_schedule(acc)

    ps = paths()
    ps["state"].mkdir(parents=True, exist_ok=True)
    lock = open(ps["state"] / f"run-{acc}.lock", "w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        print(f"[{acc}] runner already active, exiting.")
        return

    while True:
        pool = peek_pool()
        item = next((i for i in pool["items"] if i["status"].get(acc) == "待发"), None)
        if not item:
            print(f"[{acc}] queue empty, exiting.")
            return
        when = next_slot(acc_cfg, pool.get("last", {}).get(acc, 0), int(cfg.get("jitter_min", 15)))
        if os.environ.pop("PUBLISH_NOW", None):
            when = time.time()
        if when > time.time():
            print(f"[{acc}] sleeping until {datetime.datetime.fromtimestamp(when):%m-%d %H:%M} for 「{item['title']}」", flush=True)
            nap_interruptible(acc, when - time.time())
            continue

        print(f"[{acc}] publishing 「{item['title']}」", flush=True)
        res = run_script(acc, item, cfg)
        with LockedPool() as p:
            it = next(i for i in p["items"] if i["id"] == item["id"])
            it.setdefault("result", {})[acc] = res
            if res.get("ok"):
                it["status"][acc] = "已发"
                p.setdefault("last", {})[acc] = time.time()
            else:
                it["status"][acc] = "卡住"
            all_done = all(v in ("已发", "已排定时") for v in it["status"].values())
            left = count_remaining(p, acc)

        if res.get("ok"):
            msg = f"[{acc}] published 「{item['title']}」 ({left} remaining)."
            if all_done:
                msg += f"\nAll target accounts completed for 「{item['title']}」."
            notify(msg, cfg)
            check_low_water(peek_pool(), cfg)
        else:
            reason = res.get("reason", "unknown error")
            notify(f"[{acc}] 「{item['title']}」 stopped: {reason}. Run `retry {acc} {item['id']}` after resolving.", cfg, urgent=True)
            return


def cmd_check() -> int:
    """Check config and the browser bridge without opening any creator page."""
    problems: list[str] = []
    try:
        cfg = load_cfg()
    except Exception as exc:  # noqa: BLE001
        print(f"config: FAIL ({exc}). Run `publisher.py init` first.")
        return 1
    accounts = cfg.get("accounts") or {}
    if not accounts:
        problems.append("no accounts configured")
    for acc, ac in accounts.items():
        if ac.get("platform") not in SUPPORTED_PLATFORMS:
            problems.append(f"{acc}: unknown platform {ac.get('platform')!r}")
        if not ac.get("slots") and ac.get("mode") != "schedule":
            problems.append(f"{acc}: no slots")
    print(f"config: {len(accounts)} account(s)" + ("" if not problems else " with problems"))
    browser_cmd = cfg.get("browser_cmd") or ["ego-browser", "nodejs"]
    if not shutil.which(browser_cmd[0]):
        print(f"browser: FAIL ({browser_cmd[0]} not on PATH; install ego lite from https://lite.ego.app/ and finish onboarding)")
        return 1
    probe = 'const p = await profiles(); console.log("@@RESULT " + JSON.stringify({ok: true, profiles: p}));'
    try:
        r = subprocess.run(browser_cmd, input=probe, capture_output=True, text=True, timeout=120)
    except Exception as exc:  # noqa: BLE001
        print(f"browser: FAIL ({exc})")
        return 1
    line = next((l for l in (r.stdout + r.stderr).splitlines() if l.startswith("@@RESULT ")), None)
    if not line:
        print(f"browser: FAIL (no response) {(r.stdout + r.stderr).strip()[-300:]}")
        return 1
    profs = json.loads(line[9:]).get("profiles") or []
    ids = {p.get("id") for p in profs} | {p.get("name") for p in profs}
    print("browser: ok, profiles: " + ", ".join(f"{p.get('id')} ({p.get('name')})" for p in profs))
    for acc, ac in accounts.items():
        prof = ac.get("profile")
        if prof and prof not in ids:
            problems.append(f"{acc}: profile {prof!r} not found in the browser")
    for msg in problems:
        print(f"  - {msg}")
    print("next: log into each creator center in its profile, then `add ... --no-kick` and `dry <account> <item_id>`." if not problems else "fix the problems above, then run `check` again.")
    return 1 if problems else 0


def main() -> None:
    ap = argparse.ArgumentParser(description="Multi-platform short-video publisher")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("init")
    sub.add_parser("check")
    sub.add_parser("list")
    st = sub.add_parser("status")
    st.add_argument("--json", action="store_true")
    sub.add_parser("kick")

    a = sub.add_parser("add")
    a.add_argument("file")
    a.add_argument("--title", required=True)
    a.add_argument("--desc", default="")
    a.add_argument("--tags", default="")
    a.add_argument("--only", default="")
    a.add_argument("--wx-title", default="")
    a.add_argument("--wx-desc", default=None)
    a.add_argument("--wx-tags", default="")
    a.add_argument("--note", default="")
    a.add_argument("--no-kick", action="store_true")

    r = sub.add_parser("run")
    r.add_argument("acc")

    sc = sub.add_parser("schedule")
    sc.add_argument("acc")
    sc.add_argument("--dry", action="store_true")

    d = sub.add_parser("dry")
    d.add_argument("acc")
    d.add_argument("item_id")

    rt = sub.add_parser("retry")
    rt.add_argument("acc")
    rt.add_argument("item_id")

    x = ap.parse_args()
    if x.cmd == "init":
        cmd_init()
    elif x.cmd == "check":
        sys.exit(cmd_check())
    elif x.cmd == "add":
        cmd_add(x)
    elif x.cmd == "list":
        cmd_list()
    elif x.cmd == "status":
        cmd_status(as_json=x.json)
    elif x.cmd == "kick":
        kick(load_cfg())
        print("Ensured singleton runners are active for all configured accounts.")
    elif x.cmd == "run":
        cmd_run(x.acc)
    elif x.cmd == "schedule":
        cmd_schedule(x.acc, dry=x.dry)
    elif x.cmd == "dry":
        cfg = load_cfg()
        it = next(i for i in peek_pool()["items"] if i["id"] == x.item_id)
        print(json.dumps(run_script(x.acc, it, cfg, dry=True), ensure_ascii=False, indent=2))
    elif x.cmd == "retry":
        cfg = load_cfg()
        with LockedPool() as p:
            next(i for i in p["items"] if i["id"] == x.item_id)["status"][x.acc] = "待发"
        kick(cfg)
        print(f"Reset {x.item_id} on {x.acc} to pending and kicked runner.")


if __name__ == "__main__":
    main()
