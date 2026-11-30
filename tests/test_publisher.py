import datetime
import json
import os
import pathlib
import random
import tempfile
import unittest
from unittest import mock

import publisher


class PublisherEngineTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.old_home = os.environ.get("PUBLISH_HOME")
        os.environ["PUBLISH_HOME"] = self.tmp.name

    def tearDown(self):
        if self.old_home is None:
            os.environ.pop("PUBLISH_HOME", None)
        else:
            os.environ["PUBLISH_HOME"] = self.old_home
        self.tmp.cleanup()

    def test_day_slots_weekday_vs_weekend_and_friday(self):
        acc_std = {"slots": ["12:20", "19:10"], "weekend_extra": "16:00", "extra_weekdays": [5, 6]}
        # 2026-11-27 is Friday (weekday=4), 2026-11-28 is Saturday (weekday=5)
        self.assertEqual(publisher.day_slots(acc_std, datetime.date(2026, 11, 27)), ["12:20", "19:10"])
        self.assertEqual(publisher.day_slots(acc_std, datetime.date(2026, 11, 28)), ["12:20", "16:00", "19:10"])

        acc_wx = {"slots": ["12:30", "19:00"], "weekend_extra": "16:30", "extra_weekdays": [4, 5, 6]}
        self.assertEqual(publisher.day_slots(acc_wx, datetime.date(2026, 11, 26)), ["12:30", "19:00"])
        self.assertEqual(publisher.day_slots(acc_wx, datetime.date(2026, 11, 27)), ["12:30", "16:30", "19:00"])

    def test_next_slot_skips_past_and_published_slot(self):
        acc = {"slots": ["12:30", "19:00"]}
        now = datetime.datetime(2026, 11, 26, 12, 35)
        # No previous publish -> within 20-min grace window of 12:30, returns >= now
        t1 = publisher.next_slot(acc, last_ts=0, jitter_min=0, now_dt=now)
        self.assertEqual(t1, now.timestamp())

        # Already published at 12:31 -> skips 12:30 slot, picks 19:00
        last_ts = datetime.datetime(2026, 11, 26, 12, 31).timestamp()
        t2 = publisher.next_slot(acc, last_ts=last_ts, jitter_min=0, now_dt=now)
        self.assertEqual(datetime.datetime.fromtimestamp(t2), datetime.datetime(2026, 11, 26, 19, 0))

        # Jitter stays strictly within [0, jitter_min] minutes
        rng = random.Random(42)
        t3 = publisher.next_slot(acc, last_ts=last_ts, jitter_min=15, now_dt=now, rng=rng)
        delta = t3 - datetime.datetime(2026, 11, 26, 19, 0).timestamp()
        self.assertGreaterEqual(delta, 0)
        self.assertLessEqual(delta, 15 * 60)

    def test_upcoming_schedule_times_respects_taken_and_friday_extra(self):
        acc = {"slots": ["12:30", "19:00"], "weekend_extra": "16:30", "extra_weekdays": [4, 5, 6]}
        after = datetime.datetime(2026, 11, 27, 11, 0)  # Friday
        taken = {"2026-11-27 12:30"}
        res = publisher.upcoming_schedule_times(acc, 4, after, taken)
        self.assertEqual(
            [d.strftime("%Y-%m-%d %H:%M") for d in res],
            [
                "2026-11-27 16:30",
                "2026-11-27 19:00",
                "2026-11-28 12:30",
                "2026-11-28 16:30",
            ],
        )

    def test_needs_human_classification(self):
        cfg = {}
        self.assertTrue(publisher.needs_human("抖音登录失效，需要重新扫码", cfg))
        self.assertTrue(publisher.needs_human("快手触发人机/短信验证", cfg))
        self.assertTrue(publisher.needs_human("页面出现风险提示", cfg))
        self.assertFalse(publisher.needs_human("上传后表单未加载出来", cfg))
        self.assertFalse(publisher.needs_human("Element outside viewport: publish video", cfg))

    def test_init_add_and_build_script_args(self):
        publisher.cmd_init()
        cfg = publisher.load_cfg()
        self.assertIn("douyin-main", cfg["accounts"])

        dummy_vid = pathlib.Path(self.tmp.name) / "sample.mp4"
        dummy_vid.write_bytes(b"fake-mp4-data")

        ns = mock.Mock(
            file=str(dummy_vid),
            title="Test Video",
            desc="Hello world",
            tags="a,b,c",
            only="douyin-main,channels-main",
            wx_title="WX Title",
            wx_desc="WX Desc",
            wx_tags="x,y",
            note="unit-test",
            no_kick=True,
        )
        publisher.cmd_add(ns)
        pool = publisher.peek_pool()
        self.assertEqual(len(pool["items"]), 1)
        item = pool["items"][0]
        self.assertEqual(item["status"], {"douyin-main": "待发", "channels-main": "待发"})

        dy_args = publisher.build_script_args("douyin-main", cfg["accounts"]["douyin-main"], item, dry=True)
        self.assertTrue(dy_args["dry"])
        self.assertEqual(dy_args["title"], "Test Video")
        self.assertEqual(dy_args["priority_tags"], ["AI创作", "萌宠日常"])

        wx_args = publisher.build_script_args("channels-main", cfg["accounts"]["channels-main"], item, at="2026-11-29 19:00")
        self.assertEqual(wx_args["title"], "WX Title")
        self.assertEqual(wx_args["tags"], ["x", "y"])
        self.assertEqual(wx_args["at"], "2026-11-29 19:00")

    def test_check_fails_cleanly_without_browser(self):
        publisher.cmd_init()
        cfg = publisher.load_cfg()
        cfg["browser_cmd"] = ["definitely-not-a-browser-cli", "nodejs"]
        path = next(v for k, v in publisher.paths().items() if str(v).endswith("config.json"))
        path.write_text(json.dumps(cfg), encoding="utf-8")
        self.assertEqual(publisher.cmd_check(), 1)

if __name__ == "__main__":
    unittest.main()
