// Bilibili (B站) Creator Center adapter.
// ARGS: { space, profile?, file, title, desc, tags, bili_zone?, ai_note?, dry? }
// Features: Vue micro-frontend readiness wait, archives API deduplication & post-submit verification,
// recommended cover auto-selection, inner-container scrolling, AI-generated content declaration.
const AI_NOTE = ARGS.ai_note || "AI 工具制作，画面含 AI 生成内容";
const TARGET_ZONE = ARGS.bili_zone || "";
const ARCHIVES = "https://member.bilibili.com/x/web/archives?status=is_pubing%2Cpubed%2Cnot_pubed&pn=1&ps=20";
const UPLOAD_URL = "https://member.bilibili.com/platform/upload/video/frame";

async function clickEl(p, css, label, nth = 0) {
  const b = await p.evaluate(
    ({ css, nth }) => {
      const e = document.querySelectorAll(css)[nth];
      if (!e) return null;
      e.scrollIntoView({ block: "center" });
      const r = e.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    },
    { css, nth }
  );
  if (!b) throw new Error("Element not found: " + css);
  await sleep(400, 900);
  await p.mouse.click(b.x, b.y, { label });
}

async function archives(p) {
  const r = await p.fetch(ARCHIVES);
  const data = JSON.parse(r.body);
  return ((data && data.data && data.data.arc_audits) || []).map((a) => ({
    bvid: a.Archive.bvid,
    title: a.Archive.title,
    state: a.Archive.state_desc,
  }));
}

const blocked = (txt) => /验证码|人机验证|安全验证|投稿过于频繁|操作过于频繁|请先登录|扫码登录/.test(txt);
const isLoggedOut = async (p) =>
  (await p.url()).includes("passport") || /扫码登录|请先登录/.test(await p.evaluate(() => document.body?.innerText || ""));

async function waitUploadReady(p) {
  await p.waitForSelector(".bcc-upload-wrapper input[type=file], input[type=file]", { state: "attached", timeout: 45000 });
  for (let i = 0; i < 30; i++) {
    const ok = await p
      .evaluate(() => {
        const v = document.querySelector(".bcc-upload")?.__vue__;
        if (!v) return true;
        return !!(v.$parent?.$store?.state?.pre?.myinfo?.uploadsize && v.$parent?.$parent?.initFetchInfoEnd);
      })
      .catch(() => false);
    if (ok) break;
    await sleep(900, 1200);
  }
  await sleep(1500, 2500);
}

try {
  const t = await openSpace(ARGS.space, ARGS.profile);
  const p = t.page("p1");
  await go(p, UPLOAD_URL);
  await sleep(3000, 6000);
  if (await isLoggedOut(p)) {
    await t.handOff();
    result({ ok: false, reason: "B站登录失效，请重新登录" });
  } else {
    const title = String(ARGS.title || "").slice(0, 80);
    const dup = (await archives(p)).find((a) => a.title === title);
    if (dup) {
      result({ ok: true, dedup: true, bvid: dup.bvid, state: dup.state, note: "投稿管理已存在同标题稿件，跳过重投" });
    } else {
      let formReady = false;
      let needLogin = false;
      for (let attempt = 0; attempt < 2 && !formReady; attempt++) {
        if (attempt > 0) {
          console.log("bilibili upload retry", attempt + 1);
          await go(p, UPLOAD_URL);
          await sleep(3000, 5000);
          if (await isLoggedOut(p)) { needLogin = true; break; }
        }
        await waitUploadReady(p);
        const fileSel = (await p.evaluate(() => !!document.querySelector(".bcc-upload-wrapper input[type=file]")))
          ? ".bcc-upload-wrapper input[type=file]"
          : "input[type=file] >> nth=0";
        await p.setInputFiles(fileSel, [ARGS.file]);
        try {
          await p.waitForSelector('input[placeholder="请输入稿件标题"]', { timeout: 45000 });
          formReady = true;
        } catch (e) {
          if (await isLoggedOut(p)) { needLogin = true; break; }
          if (attempt === 1) {
            const snap = await p
              .evaluate(() => ({ url: location.href, text: (document.body?.innerText || "").slice(0, 300) }))
              .catch(() => ({}));
            console.log("bilibili upload form timeout snap", JSON.stringify(snap));
            throw e;
          }
        }
      }

      if (needLogin) {
        await t.handOff();
        result({ ok: false, reason: "B站登录失效，请重新登录" });
      } else {
        await sleep(2000, 4000);
        // Title
        await clickEl(p, 'input[placeholder="请输入稿件标题"]', "focus title");
        await sleep(300, 700);
        await p.keyboard.press("ControlOrMeta+a");
        await p.keyboard.press("Backspace");
        await sleep(300, 700);
        await humanType(p, title);
        await sleep(1000, 2000);

        // AI-generated content declaration
        await clickEl(p, 'input[placeholder="请选择符合您视频内容的创作声明"]', "open declaration");
        await sleep(800, 1500);
        await p.click('li:has-text("含AI生成内容")', { label: "pick AI content" });
        await sleep(800, 1500);

        // Optional zone override
        if (TARGET_ZONE) {
          await sleep(1500, 2500);
          const zone = await p.evaluate(() => document.querySelector(".video-human-type .select-item-cont")?.innerText.trim());
          if (zone !== TARGET_ZONE) {
            await clickEl(p, ".video-human-type .select-controller", "open category");
            await sleep(800, 1500);
            await clickEl(p, `.human-type-list .drop-list-v2-item[title="${TARGET_ZONE}"]`, "pick zone");
            await sleep(800, 1500);
          }
        }

        // Clear auto tags, then add custom tags (up to 10)
        for (let i = 0; i < 12; i++) {
          if (!(await p.evaluate(() => !!document.querySelector(".tag-pre-wrp .label-item-v2-container svg")))) break;
          await clickEl(p, ".tag-pre-wrp .label-item-v2-container svg", "remove default tag");
          await sleep(500, 1000);
        }
        for (const tag of (ARGS.tags || []).slice(0, 10)) {
          await clickEl(p, 'input[placeholder="按回车键Enter创建标签"]', "focus tag input");
          await sleep(300, 700);
          await humanType(p, String(tag).replace(/^#+/, ""));
          await sleep(400, 900);
          await p.keyboard.press("Enter");
          await sleep(800, 1500);
        }

        // Description
        await clickEl(p, ".ql-editor", "focus description");
        await sleep(500, 1000);
        await humanType(p, (ARGS.desc ? ARGS.desc + "\n" : "") + AI_NOTE);
        await sleep(1000, 2000);

        // Wait for upload completion & select first recommended cover
        let coverOk = false;
        for (let i = 0; i < 90; i++) {
          const st = await p.evaluate(() => ({
            empty: !!document.querySelector(".cover-empty"),
            rec: !!document.querySelector("div.img-item-cover"),
            up: /上传完成/.test(document.body.innerText),
          }));
          if (st.up && !st.empty) { coverOk = true; break; }
          if (st.up && st.empty && st.rec) {
            await clickEl(p, "div.img-item-cover", "pick recommended cover");
            await sleep(2000, 3000);
            continue;
          }
          await sleep(2000, 3000);
        }

        const form = await p.evaluate(() => ({
          title: document.querySelector('input[placeholder="请输入稿件标题"]')?.value || "",
          decl: document.querySelector('input[placeholder="请选择符合您视频内容的创作声明"]')?.value || "",
          zone: document.querySelector(".video-human-type .select-item-cont")?.innerText.trim(),
          tags: [...document.querySelectorAll(".tag-pre-wrp .label-item-v2-content")].map((e) => e.innerText),
        }));
        console.log("bilibili form", JSON.stringify(form));

        if (!coverOk) {
          result({ ok: false, reason: "视频未上传完成或封面未选上" });
        } else if (form.decl !== "含AI生成内容" || !form.title) {
          result({ ok: false, reason: "表单核对未通过：" + JSON.stringify(form) });
        } else if (dryStop({ form })) {
          // dry-run complete
        } else {
          await p.mouse.move(1300, 400);
          await sleep(5000, 12000);
          await clickEl(p, "span.submit-add", "submit video");

          let ok = false;
          let txt = "";
          for (let i = 0; i < 30; i++) {
            await sleep(1500, 2500);
            txt = await p.evaluate(() => document.body.innerText);
            if (txt.includes("稿件投递成功")) { ok = true; break; }
            if (blocked(txt)) break;
          }
          if (!ok && blocked(txt)) {
            await t.handOff();
            result({
              ok: false,
              reason: "B站触发验证/频繁提示/登录失效：" + (txt.match(/[^\n]*(验证|频繁|登录)[^\n]*/) || [""])[0].slice(0, 80),
            });
          } else {
            // Authoritative confirmation via archives API
            let hit = null;
            for (let i = 0; i < 8 && !hit; i++) {
              hit = (await archives(p)).find((a) => a.title === title);
              if (!hit) await sleep(8000, 12000);
            }
            if (hit) result({ ok: true, bvid: hit.bvid, state: hit.state });
            else result({ ok: false, reason: ok ? "提示投递成功但 archives 接口未查到，请先核对" : "点击投稿后未出成功提示且 archives 未查到" });
          }
        }
      }
    }
  }
} catch (e) {
  result({ ok: false, reason: "脚本异常 " + String(e.message || e).slice(0, 200) });
}
