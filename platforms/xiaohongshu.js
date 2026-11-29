// Xiaohongshu (小红书) Creator Center adapter.
// ARGS: { space, profile?, expect_account?, file, title, desc, tags, screenshot_dir?, dry? }
// Features: auto multi-profile account matching, geolocation prompt denial, micro-frontend upload polling,
// stuck-at-100% retry, sticky-footer avoidance, closed shadow-DOM publish click with 30s re-click & diagnostic capture.
const BLOCK_RE = /验证码|滑块|安全验证|身份验证|人机验证|疑似|异常操作|操作频繁|账号存在风险/;
const slow = (a, b) => sleep(a * 1.3, b * 1.3);

async function typeSlow(p, text) {
  for (const ch of String(text || "")) {
    await p.keyboard.type(ch);
    await sleep(90, 260);
    if (Math.random() < 0.1) await sleep(400, 1200);
  }
}

async function bodyText(p) {
  return await p.evaluate(() => document.body?.innerText || "");
}

async function wander(p) {
  await p.mouse.move(500 + Math.random() * 400, 250 + Math.random() * 300, { label: "look around" });
  for (let i = 0; i < 1 + Math.floor(Math.random() * 3); i++) {
    await p.mouse.wheel(0, 120 + Math.random() * 250, { label: "scroll page" });
    await sleep(800, 2200);
  }
}

async function claimSpace(name, profileId) {
  const s = (await listTaskSpaces()).find((x) => x.name === name);
  if (s && profileId && s.profileId !== profileId) return null;
  const opts = profileId ? { profileId } : {};
  const t = !s
    ? await taskSpace(name, opts)
    : s.ownership === "user"
      ? await claimTaskSpace(s.id)
      : s.ownership === "agentDelegatedToUser"
        ? await takeOverTaskSpace(s.id)
        : await taskSpace(s.id);
  const page = (await t.pages())[0] ?? (await t.adopt((await t.tabs())[0].page));
  return { t, p: page };
}

async function homeAccount(p, expectAccount) {
  for (let round = 0; round < 2; round++) {
    if (round === 0) await go(p, "https://creator.xiaohongshu.com/new/home");
    else await p.reload({ timeout: 60000 });
    for (let i = 0; i < 30; i++) {
      await sleep(2000, 2500);
      const u = await p.url();
      if (u.includes("/login")) return "login";
      const txt = await bodyText(p).catch(() => "");
      const m = txt.match(/小红书账号[:：]\s*(\S+)/);
      if (m) {
        if (!expectAccount) return "ok";
        return m[1] === String(expectAccount) ? "ok" : "other";
      }
    }
  }
  return "blank";
}

async function openXhs(name, preferredProfile, expectAccount) {
  const tried = [];
  let order = [];
  if (expectAccount && typeof profiles === "function") {
    const allP = (await profiles()).map((x) => x.id);
    order = preferredProfile ? [preferredProfile, ...allP.filter((x) => x !== preferredProfile)] : allP;
  } else {
    order = [preferredProfile || ""];
  }
  let first = null;
  for (const pid of order) {
    const nm = !preferredProfile || pid === preferredProfile ? name : `${name}@${pid}`;
    const sp = await claimSpace(nm, pid || undefined);
    if (!sp) { tried.push(`${pid}:space-profile-mismatch`); continue; }
    if (!first) first = sp;
    const st = await homeAccount(sp.p, expectAccount);
    tried.push(`${pid || "default"}:${st}`);
    if (st === "ok") return { ...sp, tried };
  }
  if (!first) throw new Error("No available Xiaohongshu task space: " + tried.join(", "));
  return { ...first, tried, bad: true };
}

async function noteListed(p, title) {
  await go(p, "https://creator.xiaohongshu.com/new/note-manager");
  for (let i = 0; i < 20; i++) {
    await sleep(2000, 2500);
    const u = await p.url();
    if (u.includes("/login")) return false;
    const txt = await bodyText(p).catch(() => "");
    if (/20\d\d-\d\d-\d\d|暂无笔记|暂无数据/.test(txt)) {
      return txt.split("\n").some((l) => l.trim() === title);
    }
  }
  return (await bodyText(p).catch(() => "")).split("\n").some((l) => l.trim() === title);
}

async function pickTopic(p, tag) {
  let idx = -1;
  for (let i = 0; i < 8; i++) {
    idx = await p.evaluate((t) => {
      const c = document.querySelector("#creator-editor-topic-container");
      if (!c || !c.offsetParent) return -2;
      const its = [...c.querySelectorAll(".item")];
      if (!its.length) return -2;
      const k = its.findIndex((e) => e.innerText.split("\n")[0].trim() === "#" + t);
      return k < 0 ? 0 : k;
    }, tag);
    if (idx >= 0) break;
    await sleep(600, 900);
  }
  if (idx < 0) return false;
  await p.click(`#creator-editor-topic-container .item >> nth=${idx}`, { label: "pick topic " + tag });
  return true;
}

async function bringUp(p, sel) {
  for (let i = 0; i < 6; i++) {
    const y = await p.evaluate((s) => {
      const el = s.startsWith("text=")
        ? [...document.querySelectorAll("body *")].filter((e) => e.offsetParent && e.innerText && e.innerText.trim() === s.slice(5)).pop()
        : document.querySelector(s);
      if (!el) return 0.3;
      const r = el.getBoundingClientRect();
      return r.y / innerHeight;
    }, sel);
    if (y > 0.12 && y < 0.55) return;
    await p.mouse.move(700, 380, { label: "hover form" });
    await p.mouse.wheel(0, y >= 0.55 ? 160 : -160, { label: "scroll form" });
    await sleep(500, 1100);
  }
}

try {
  const title = Array.from(String(ARGS.title || "")).slice(0, 20).join("");
  const tags = (ARGS.tags || []).slice(0, 10).map((x) => String(x).replace(/^#+/, ""));
  const { t, p, tried, bad } = await openXhs(ARGS.space, ARGS.profile, ARGS.expect_account);
  const txt = await bodyText(p);

  if (bad) {
    await t.handOff();
    result({ ok: false, reason: "未找到已登录的目标小红书账号（" + tried.join(", ") + "），请重新扫码登录" });
  } else if (BLOCK_RE.test(txt)) {
    await t.handOff();
    result({ ok: false, reason: "小红书首页出现验证/风控提示，请人工处理" });
  } else if (await noteListed(p, title)) {
    result({ ok: true, dedup: true, note: "笔记管理已存在同标题笔记，跳过重复发布" });
  } else {
    await wander(p);
    let ready = false;
    let uploaded = false;
    let upNote = "";
    let needLogin = false;
    let blockedInUpload = false;

    for (let attempt = 0; attempt < 3 && !uploaded && !needLogin && !blockedInUpload; attempt++) {
      await go(p, "https://creator.xiaohongshu.com/publish/publish?from=menu");
      // Preempt browser geolocation permission prompt so automation is not interrupted
      await p
        .evaluate(() => {
          const deny = (s, e) => { if (e) setTimeout(() => e({ code: 1, message: "User denied Geolocation" }), 0); };
          try {
            Object.defineProperty(Navigator.prototype, "geolocation", {
              configurable: true,
              get() { return { getCurrentPosition: deny, watchPosition: (s, e) => { deny(s, e); return 0; }, clearWatch() {} }; },
            });
          } catch (_) {}
        })
        .catch(() => {});

      let fileSel = null;
      let loginHits = 0;
      for (let i = 0; i < 25; i++) {
        await sleep(2000, 2500);
        const st = await p
          .evaluate(() => {
            const text = document.body?.innerText || "";
            const hasUpload = !!document.querySelector("input.upload-input");
            const hasVideoFile = !!document.querySelector('input[type="file"][accept*="mp4"], input[type="file"][accept*="video"]');
            return {
              hasUpload,
              hasVideoFile,
              isLogin: location.href.includes("/login") || /扫码登录|手机号登录/.test(text),
              text,
            };
          })
          .catch(() => ({ hasUpload: false, hasVideoFile: false, isLogin: false, text: "" }));
        if (st.hasUpload) { fileSel = "input.upload-input"; break; }
        if (st.hasVideoFile) { fileSel = 'input[type="file"][accept*="mp4"], input[type="file"][accept*="video"]'; break; }
        if (BLOCK_RE.test(st.text)) { blockedInUpload = true; break; }
        if (st.isLogin) { if (++loginHits >= 2) { needLogin = true; break; } }
        else loginHits = 0;
      }
      if (needLogin || blockedInUpload) break;
      if (!fileSel) {
        const snap = await p
          .evaluate(() => ({ url: location.href, text: (document.body?.innerText || "").replace(/\s+/g, " ").slice(0, 200) }))
          .catch(() => ({}));
        console.log("xhs upload input timeout attempt", attempt + 1, JSON.stringify(snap));
        upNote = "上传入口未加载出来";
        continue;
      }

      await p.mouse.move(600 + Math.random() * 200, 350 + Math.random() * 150, { label: "look at upload area" });
      await slow(1500, 3500);
      await p.setInputFiles(fileSel, [ARGS.file]);

      ready = false;
      for (let i = 0; i < 90; i++) {
        await sleep(2000, 2500);
        ready = await p.evaluate(() => !!document.querySelector('input[placeholder*="填写标题"]'));
        if (ready) break;
      }
      if (!ready) { upNote = "表单未出现"; continue; }

      let at100 = 0;
      for (let i = 0; i < 100; i++) {
        const st = await p.evaluate(() => {
          const t = document.body.innerText;
          return t.includes("重新上传") ? "done" : /上传中\s*100%/.test(t) ? "100" : "up";
        });
        if (st === "done") { uploaded = true; break; }
        if (st === "100") {
          if (!at100) at100 = Date.now();
          else if (Date.now() - at100 > 60000) { upNote = "卡在上传中 100%"; break; }
        } else {
          at100 = 0;
        }
        await sleep(2000, 2600);
      }
      if (!uploaded && !upNote) upNote = "4 分钟未上传完成";
    }

    if (needLogin) {
      await t.handOff();
      result({ ok: false, reason: "小红书发布页登录失效，请重新扫码登录" });
    } else if (blockedInUpload) {
      await t.handOff();
      result({ ok: false, reason: "小红书发布页出现验证/风控提示，请人工处理" });
    } else if (ready && !uploaded) {
      result({ ok: false, reason: `视频上传 3 次均未完成（${upNote}），未填表也未点发布` });
    } else if (!ready) {
      result({ ok: false, reason: upNote ? `上传页重试 3 次失败（${upNote}）` : "上传后表单未出现" });
    } else {
      await slow(2500, 5000);
      await p.click('button:has-text("我知道了")', { label: "dismiss tip" }).catch(() => {});
      await slow(800, 1800);
      await wander(p);

      await bringUp(p, 'input[placeholder*="填写标题"]');
      await p.click('input[placeholder*="填写标题"]', { label: "focus title" });
      await slow(800, 1800);
      await typeSlow(p, title);
      await slow(1500, 3500);

      await bringUp(p, "div.tiptap.ProseMirror");
      const r = await p.evaluate(() => {
        const rect = document.querySelector(".tiptap").getBoundingClientRect();
        return [rect.x, rect.y];
      });
      await p.mouse.click(r[0] + 60 + Math.random() * 120, r[1] + 15 + Math.random() * 15, { label: "focus description" });
      await slow(800, 1800);
      if (!String(await p.evaluate(() => document.activeElement && document.activeElement.className)).includes("tiptap")) {
        throw new Error("正文编辑器未拿到焦点");
      }
      await typeSlow(p, ARGS.desc || "");
      await slow(1000, 2500);
      await p.keyboard.press("Enter");
      await sleep(600, 1200);
      for (const tag of tags) {
        await typeSlow(p, "#" + tag);
        await slow(1800, 3000);
        if (!(await pickTopic(p, tag))) {
          for (let i = 0; i < Array.from(tag).length + 1; i++) {
            await p.keyboard.press("Backspace");
            await sleep(80, 180);
          }
        }
        await slow(1000, 2200);
      }
      await slow(1500, 3000);

      // Scroll declaration trigger into upper half to avoid sticky publish footer overlap
      await bringUp(p, "text=添加内容类型声明");
      await p.click('text="添加内容类型声明"', { label: "open content declaration" });
      await slow(1500, 2500);
      await p.click('text="笔记含AI合成内容"', { label: "pick AI content" });
      await slow(1500, 2500);

      const btnReady = () =>
        p.evaluate(() => {
          const b = document.querySelector("xhs-publish-btn");
          return (
            document.body.innerText.includes("重新上传") &&
            !!b &&
            b.getAttribute("submit-disabled") !== "true" &&
            b.getAttribute("submit-loading") !== "true"
          );
        });
      let canSubmit = false;
      for (let i = 0; i < 90; i++) {
        if ((canSubmit = await btnReady())) break;
        await sleep(2000, 3000);
      }
      const f = await p.evaluate(() => ({
        title: document.querySelector('input[placeholder*="填写标题"]')?.value || "",
        topics: document.querySelectorAll(".tiptap a.tiptap-topic").length,
        ai: [...document.querySelectorAll(".d-select-content")].some((e) => e.innerText.includes("AI合成")),
        body: document.body.innerText,
      }));
      if (!canSubmit) {
        result({ ok: false, reason: "等待约 4 分钟发布按钮仍不可点，未点发布" });
      } else if (f.title !== title) {
        result({ ok: false, reason: `标题未填对：${f.title}` });
      } else if (!f.ai) {
        result({ ok: false, reason: "AI 合成声明未选上" });
      } else if (BLOCK_RE.test(f.body)) {
        await t.handOff();
        result({ ok: false, reason: "发布页出现验证/风控提示，请人工处理" });
      } else if (dryStop({ title: f.title, topics: f.topics })) {
        // dry-run complete
      } else {
        await slow(5000, 15000);
        // Publish button lives inside a closed shadow root (<xhs-publish-btn>); compute coordinates from host rect
        const b = await p.evaluate(() => {
          const rect = document.querySelector("xhs-publish-btn").getBoundingClientRect();
          return [rect.x, rect.y, rect.width, rect.height];
        });
        const bx = b[0] + b[2] / 2 + 72;
        const by = b[1] + b[3] / 2 - 1;
        await p.mouse.move(bx - 40, by + 10, { label: "move to publish" });
        await slow(1500, 3500);
        await p.mouse.click(bx - 12 + Math.random() * 24, by - 5 + Math.random() * 10, { label: "publish note" });

        const clickConfirm = () =>
          p.evaluate(() => {
            const dlg = [...document.querySelectorAll('.d-modal, .el-dialog, [role="dialog"], .d-popover')].filter((e) => e.offsetParent);
            for (const d of dlg) {
              const btn = [...d.querySelectorAll("button, .d-button")].find((x) => /^(确认发布|继续发布|确定|确认|发布)$/.test(x.innerText.trim()));
              if (btn) { btn.click(); return d.innerText.slice(0, 80); }
            }
            return null;
          });

        let done = false;
        let blocked = false;
        let reclicked = false;
        let confirmed = null;
        for (let i = 0; i < 50; i++) {
          await sleep(1500, 2000);
          if ((await p.url()).includes("/publish/success")) { done = true; break; }
          const bt = await bodyText(p).catch(() => "");
          if (BLOCK_RE.test(bt)) { blocked = true; break; }
          const c = await clickConfirm().catch(() => null);
          if (c) { confirmed = c; continue; }
          if (i === 16 && !reclicked && (await p.url()).includes("/publish/publish") && (await btnReady())) {
            reclicked = true;
            await p.mouse.move(bx - 30, by + 8, { label: "move to publish again" });
            await slow(800, 1600);
            await p.mouse.click(bx - 12 + Math.random() * 24, by - 5 + Math.random() * 10, { label: "publish note again" });
          }
        }
        if (!done && !blocked && ARGS.screenshot_dir) {
          const stamp = new Date().toISOString().replace(/[:.]/g, "-");
          await p.screenshot({ path: `${ARGS.screenshot_dir}/xhs-nosuccess-${stamp}.png` }).catch(() => {});
          const diag = await p
            .evaluate(() => {
              const btn = document.querySelector("xhs-publish-btn");
              return {
                url: location.href,
                btn: btn ? [...btn.attributes].map((a) => a.name + "=" + a.value).join(" ") : null,
                text: document.body.innerText.slice(-1200),
              };
            })
            .catch((e) => String(e));
          console.log("XHS-NOSUCCESS", JSON.stringify({ reclicked, confirmed, diag }));
        }

        if (done) {
          await slow(4000, 7000);
          result({ ok: true, listed: await noteListed(p, title) });
        } else if (blocked) {
          await t.handOff();
          result({ ok: false, reason: "点击发布后出现验证/风控提示，请人工处理" });
        } else if (await noteListed(p, title)) {
          result({ ok: true, note: "未跳转成功页，但笔记管理中已确认发布成功" });
        } else {
          result({ ok: false, reason: "点击发布后未跳转成功页，笔记管理中也未查到，请人工核对后再重试" });
        }
      }
    }
  }
} catch (e) {
  const m = String(e.message || e);
  result({
    ok: false,
    reason: (/permission prompt/i.test(m) ? "浏览器权限弹窗（定位/通知），请人工关闭后继续：" : "脚本异常 ") + m.slice(0, 200),
  });
}
