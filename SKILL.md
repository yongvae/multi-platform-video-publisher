---
name: multi-platform-video-publisher
description: Publish finished short videos to Douyin, Kuaishou, Xiaohongshu, Bilibili and WeChat Channels (视频号) from a pool, one runner per account on fixed time slots, with WeChat Channels using the platform's own scheduled publishing. Use when the user wants to "publish to all platforms", "put this video in the queue", set up a new account, or check why a post is stuck.
---

# Multi-platform video publisher

A finished video goes into a pool (`pool.json`). Each account has one runner that takes the next pending video at its own time slots. WeChat Channels logs out after about a day, so it uses the platform's scheduled publishing instead: one login schedules everything pending.

Rules that never change: act like a person (the scripts already pace clicks and typing), always tick the platform's AI-generated-content label, and stop for a human on any login, QR code, SMS, captcha or risk prompt. Never try to get around them.

## Files

| Path | Role |
|---|---|
| `publisher.py` | Pool (file lock), per-account runners, slot timing, Channels batch scheduling, low-stock alert, `check` |
| `platforms/_human.js` | Pauses, typing, navigation, task-space handling, `dryStop()`, `handOff()` |
| `platforms/_shadow.js` | Clicks inside Shadow DOM hosts (WeChat Channels) |
| `platforms/<platform>.js` | Upload, duplicate check, form, AI label, publish, confirmation |
| `examples/config.example.json` | One account per platform |

Data lives in `~/.multi-platform-publisher` (set `PUBLISH_HOME` to move it).

## First-time setup

1. Install the browser: ego lite from https://lite.ego.app/ (macOS or Windows). Finish its onboarding so the `ego-browser` command is on PATH. Any other browser CLI that runs Playwright-style scripts with `profiles()`, `taskSpace()` and related calls works too; set `browser_cmd`.
2. `python3 publisher.py init`, then edit `config.json`: for each account set `platform`, `profile` (the browser profile id, e.g. `Profile 2`), `slots`, and optionally `weekend_extra` / `extra_weekdays`. For WeChat Channels set `"mode": "schedule"`. Set `notify_cmd` to anything that takes a message as its last argument (a chat webhook script, `osascript`, or `echo`).
3. `python3 publisher.py check`. It confirms the config, that the browser answers, and that every configured profile exists. It opens no creator page.
4. In each profile, the user logs into that platform's creator center once. Ask the user to do this; never type their password.
5. Dry run every account before the first real post:
   ```bash
   python3 publisher.py add /abs/sample.mp4 --title "Dry run" --only <account> --no-kick
   python3 publisher.py dry <account> <item_id>
   ```
   Expect `{"ok": true, "dry": true}`: every field filled, Publish not clicked. Then remove the test item from `pool.json`.

## Daily use

- Add: `python3 publisher.py add <video.mp4> --title "..." --desc "..." --tags "a,b,c" [--only acc1,acc2] [--wx-title "..."]`. Adding wakes the runners.
- Look: `python3 publisher.py list`, `python3 publisher.py status --json`.
- WeChat Channels: `python3 publisher.py schedule <account>` after the user scans the login QR code; it fills the earliest free slots days ahead.
- After a reboot: `python3 publisher.py kick`.
- After the user cleared a login or verification: `python3 publisher.py retry <account> <item_id>`.

Platform limits the scripts already apply: Xiaohongshu title ≤ 20 characters, Kuaishou ≤ 4 tags, Douyin ≤ 5 tags, Channels short title 6–16 characters without commas or emoji.

## When something stops

- The result says login, QR code, SMS, captcha, verification or risk: tell the user what the page shows and wait. Retry only after they say it is cleared.
- Publish was clicked but no confirmation came back: open that platform's content manager and look before retrying. A blind retry can post the video twice.
- Timeouts, a selector not found, a loading mask that never clears: read the log named in the result, fix the script, pass `dry` again, then `retry`.

## Changing platform scripts

Keep the pacing, the duplicate check and the AI-label check. After any change to `platforms/*.js`, pass `dry` on that account before going live again.
