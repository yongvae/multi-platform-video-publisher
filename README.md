# multi-platform-video-publisher

A small publishing queue for short videos on Douyin, Kuaishou, Xiaohongshu, Bilibili and WeChat Channels (视频号), driven through a logged-in browser.

[中文](./README.zh-CN.md) · Agent skill: [`SKILL.md`](./SKILL.md)

## What it does

- **Pool.** `publisher.py add` drops a finished video into a file-locked pool (`pool.json`). Producing a video and publishing it are separate steps.
- **One runner per account.** Each account publishes from the pool at its own fixed daily slots (with an optional weekend extra slot and a random delay).
- **WeChat Channels scheduling.** The Channels web login lasts about a day, so `mode: "schedule"` uses the platform's own scheduled publishing: log in once and the pending videos are scheduled days ahead.
- **Stops for people.** On login, QR code, SMS, captcha or risk prompts it stops and calls your `notify_cmd`. It never tries to get around verification.
- **AI label.** Every adapter ticks the platform's AI-generated-content label.

Python standard library only.

## Quick start

Needs Python 3.10+ and a browser that agents can drive with logged-in profiles. The default is ego lite (https://lite.ego.app/, macOS and Windows): install it and finish onboarding so `ego-browser` is on PATH. Any CLI that runs Playwright-style scripts with the same calls works; set `browser_cmd`.

```bash
./publisher.py init                      # writes ~/.multi-platform-publisher/config.json
# edit accounts, profiles and slots (see examples/config.example.json)
./publisher.py check                     # config, browser and profiles; opens no creator page
# log into each creator center once in its profile

./publisher.py add /abs/video.mp4 --title "Title" --desc "Caption" --tags "a,b,c"
./publisher.py dry douyin-main <item_id> # fill every field, don't click publish
./publisher.py list                      # pool and per-account status
./publisher.py kick                      # start runners for accounts with pending items
./publisher.py schedule channels-main    # Channels: schedule all pending videos
./publisher.py retry <account> <item_id> # after you fixed a stuck item
```

Do a dry run on each account before the first real post. Use it only on accounts you own or are authorised to run, and keep the AI-content label.

## Tests

```bash
python3 -m unittest discover -s tests -v
```

## License

[MIT](./LICENSE)
