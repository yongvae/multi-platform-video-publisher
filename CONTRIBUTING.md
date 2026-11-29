# Contributing

Contributions for new platform adapters, selector updates, and scheduling improvements are welcome.

## Guidelines

1. **No personal or proprietary data.** Never commit personal account IDs, cookies, browser profile names tied to real people, local absolute paths, or internal company tool/platform names. Keep all account specifics inside user-local `config.json`.
2. **Preserve human-like pacing and safety gates.** Do not remove typing jitter, mouse movement, AI-content disclosure verification, or immediate human handoff on captchas/SMS/risk prompts.
3. **Dry-run before PR.** Verify any platform adapter change with `python3 publisher.py dry <account> <item_id>` and ensure `python3 -m unittest discover -s tests -v` passes.
