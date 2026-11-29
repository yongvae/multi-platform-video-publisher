// Douyin (抖音) Creator Center adapter.
// ARGS: { space, profile?, file, title, desc, tags, priority_tags?, max_desc_len?, dry? }
// Features: pre-upload deduplication, resilient commit navigation, atomic upload-input polling,
// <=5 tag truncation (with optional priority campaign tags), AI-generated declaration, SMS gate handoff.
const MANAGE_URL = "https://creator.douyin.com/creator-micro/content/manage";
const UPLOAD_URL = "https://creator.douyin.com/creator-micro/content/upload";

function buildDouyinTags(rawTags, priorityTags) {
  const out = [];
  const pushClean = (t) => {
    const clean = String(t || "").replace(/^#+/, "").trim();
    if (!clean || out.includes(clean)) return;
    out.push(clean);
  };
  for (const t of priorityTags || []) {
    pushClean(t);
    if (out.length >= 5) return out.slice(0, 5);
  }
  for (const t of rawTags || []) {
    pushClean(t);
    if (out.length >= 5) break;
  }
  return out.slice(0, 5);
}

function buildDouyinDesc(desc, maxLen) {
  const s = String(desc || "").replace(/\s+/g, " ").trim();
  const limit = Number(maxLen) > 0 ? Number(maxLen) : 0;
  if (!limit || s.length <= limit) return s;
  const reSentence = new RegExp(`^(.{8,${limit + 2}}?[。！？~～…])`);
  const m = s.match(reSentence);
  if (m) return m[1];
  const reClause = new RegExp(`^(.{8,${Math.max(10, limit - 2)}}?)[，,；;]`);
  const m2 = s.match(reClause);
  return m2 ? m2[1] : s.slice(0, limit);
}

try {
  const t = await openSpace(ARGS.space, ARGS.profile);
  const p = t.page("p1");

  // 0. Pre-upload deduplication via Content Management page
  let needLogin = false;
  let duplicated = false;
  await p.evaluate(() => { window.onbeforeunload = null; }).catch(() => {});
  await go(p, MANAGE_URL, 60000, "commit").catch(() => {});
  for (let i = 0; i < 15; i++) {
    await sleep(1500, 2200);
    const st = await p
      .evaluate((key) => {
        const txt = document.body?.innerText || "";
        if (txt.includes("扫码登录")) return { login: true };
        if (txt.includes("内容管理") && (txt.includes("编辑作品") || txt.includes("作品 ("))) {
          return { ready: true, dup: key.length >= 6 && txt.includes(key) };
        }
        return {};
      }, String(ARGS.title || "").slice(0, 14))
      .catch(() => ({}));
    if (st.login) { needLogin = true; break; }
    if (st.ready) { duplicated = !!st.dup; break; }
  }

  if (needLogin) {
    await t.handOff();
    result({ ok: false, reason: "抖音登录失效，需要重新扫码" });
  } else if (duplicated) {
    result({ ok: true, dedup: true, note: "作品管理已存在同标题视频，跳过重复发布" });
  } else {
    // 1. Open upload page & atomically poll file input mounting
    let readyFile = false;
    for (let attempt = 0; attempt < 2 && !readyFile && !needLogin; attempt++) {
      await p.evaluate(() => { window.onbeforeunload = null; }).catch(() => {});
      await go(p, UPLOAD_URL, 90000, "commit");
      let scanHits = 0;
      for (let i = 0; i < 48; i++) {
        await sleep(2000, 3000);
        const st = await p
          .evaluate(() => ({
            hasFile: !!document.querySelector("input[type=file]"),
            hasScan: (document.body?.innerText || "").includes("扫码登录"),
          }))
          .catch(() => ({ hasFile: false, hasScan: false }));
        if (st.hasFile) { readyFile = true; break; }
        if (st.hasScan) {
          if (++scanHits >= 2) { needLogin = true; break; }
        } else {
          scanHits = 0;
        }
      }
      if (!readyFile && !needLogin) {
        const snap = await p
          .evaluate(() => ({ url: location.href, text: (document.body?.innerText || "").replace(/\s+/g, " ").slice(0, 200) }))
          .catch(() => ({}));
        console.log("douyin upload wait timeout attempt", attempt + 1, JSON.stringify(snap));
      }
    }

    if (needLogin) {
      await t.handOff();
      result({ ok: false, reason: "抖音登录失效，需要重新扫码" });
    } else if (!readyFile) {
      result({ ok: false, reason: "上传页两次均未加载出上传入口（file input）" });
    } else {
      await sleep(1000, 2000);
      await p.setInputFiles("input[type=file] >> nth=0", [ARGS.file]);
      let ready = false;
      for (let i = 0; i < 90; i++) {
        await sleep(2000, 2500);
        ready = await p.evaluate(() => !!document.querySelector('input[placeholder*="填写作品标题"]'));
        if (ready) break;
      }
      if (!ready) {
        result({ ok: false, reason: "上传后表单未加载出来" });
      } else {
        await sleep(2000, 5000);
        for (const b of ["我知道了", "完成"]) {
          await p.click(`button:has-text("${b}")`, { label: "dismiss guide" }).catch(() => {});
          await sleep(500, 1000);
        }
        const dyTags = buildDouyinTags(ARGS.tags, ARGS.priority_tags);
        const dyDesc = buildDouyinDesc(ARGS.desc, ARGS.max_desc_len);

        await scrollClick(p, { css: 'input[placeholder*="填写作品标题"]' }, "focus title");
        await sleep(500, 1500);
        await humanType(p, String(ARGS.title || "").slice(0, 30));
        await sleep(1000, 2500);

        await scrollClick(p, { css: "div.zone-container[contenteditable]" }, "focus description");
        await sleep(500, 1500);
        if (dyDesc) await humanType(p, dyDesc + " ");
        for (const tag of dyTags) {
          await humanType(p, "#" + tag);
          await sleep(800, 1500);
          await p.keyboard.press("Space");
          await sleep(500, 1000);
        }
        await sleep(1500, 3000);

        // AI-generated content declaration
        await scrollClick(p, { text: "请选择自主声明", exact: true }, "open declaration");
        await sleep(1500, 2500);
        await scrollClick(p, { css: ".semi-modal-content *", text: "内容由AI生成", exact: true }, "pick AI generated");
        await sleep(800, 1500);
        await scrollClick(p, { css: ".semi-modal-content button", text: "确定", exact: true }, "confirm declaration");
        await sleep(1500, 2500);

        let up = false;
        for (let i = 0; i < 120; i++) {
          up = await p.evaluate(() => document.body.innerText.includes("重新上传"));
          if (up) break;
          await sleep(2000, 3000);
        }
        for (const b of ["我知道了", "完成"]) {
          await p.click(`button:has-text("${b}")`, { label: "dismiss guide" }).catch(() => {});
          await sleep(500, 1000);
        }
        const aiOk = await p.evaluate(() => document.body.innerText.includes("内容由AI生成"));
        if (!up) {
          result({ ok: false, reason: "视频未上传完成（未出现重新上传），未点发布" });
        } else if (!aiOk) {
          result({ ok: false, reason: "AI 声明未选上，未点发布" });
        } else if (dryStop({ tags: dyTags, desc: dyDesc })) {
          // dry-run complete
        } else {
          await sleep(5000, 15000);
          await scrollClick(p, { css: "button", text: "发布", exact: true }, "publish video");
          let done = false;
          let sms = false;
          for (let i = 0; i < 40; i++) {
            await sleep(2000, 3000);
            const u = await p.evaluate(() => location.href);
            if (u.includes("/content/manage")) { done = true; break; }
            if (await p.evaluate(() => /接收短信验证码|身份验证|安全验证|滑块/.test(document.body.innerText))) {
              sms = true;
              break;
            }
          }
          if (done) result({ ok: true, tags: dyTags });
          else if (sms) {
            await t.handOff();
            result({ ok: false, reason: "抖音触发短信/身份验证，请人工处理" });
          } else {
            result({ ok: false, reason: "点击发布后未跳转到作品管理页，请核对后再重试" });
          }
        }
      }
    }
  }
} catch (e) {
  result({ ok: false, reason: "脚本异常 " + String(e.message || e).slice(0, 200) });
}
