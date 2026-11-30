# multi-platform-video-publisher

一个简单的短视频发布队列：通过已登录的浏览器，把成片发到抖音、快手、小红书、B 站和微信视频号。

[English](./README.md) · Agent Skill：[`SKILL.md`](./SKILL.md)

## 能做什么

- **待发布池**：`publisher.py add` 把成片放进带文件锁的池子（`pool.json`），出片和发布是两步。
- **每个账号一个进程**：各账号按自己的固定时段从池子里取片发（可设周末加发时段和随机延后）。
- **视频号定时发表**：视频号网页登录大约一天就失效，`mode: "schedule"` 改用平台自带的定时发表，扫码登录一次就把待发的排到未来几天。
- **遇到验证就停**：碰到登录、扫码、短信、验证码、风控提示，就停下来并调用你配置的 `notify_cmd`，不会绕过验证。
- **AI 声明**：每个平台都会勾选「AI 生成内容」声明。

只依赖 Python 标准库。

## 快速开始

需要 Python 3.10+，以及一个能让 Agent 操作已登录 profile 的浏览器。默认用 ego lite（https://lite.ego.app/ ，支持 macOS 和 Windows）：安装后完成引导，`ego-browser` 命令就在 PATH 里了。其他能执行同样 Playwright 风格脚本的 CLI 也可以，改 `browser_cmd` 即可。

```bash
./publisher.py init                      # 生成 ~/.multi-platform-publisher/config.json
# 改账号、profile 和时段（参考 examples/config.example.json）
./publisher.py check                     # 检查配置、浏览器和 profile，不打开任何创作者后台
# 在每个 profile 里登录一次对应平台的创作者中心

./publisher.py add /abs/video.mp4 --title "标题" --desc "文案" --tags "a,b,c"
./publisher.py dry douyin-main <条目id>  # 只填表，不点发布
./publisher.py list                      # 看池子和各账号状态
./publisher.py kick                      # 拉起有待发条目的账号进程
./publisher.py schedule channels-main    # 视频号：把待发的一次排进定时
./publisher.py retry <账号> <条目id>     # 处理完卡住的条目后重新排队
```

每个账号正式发布前，先空跑一次。只在自己的账号或获得授权的账号上使用，并保留 AI 内容标识。

## 测试

```bash
python3 -m unittest discover -s tests -v
```

## 许可

[MIT](./LICENSE)
