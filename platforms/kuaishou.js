// Kuaishou (快手) Creator Platform adapter.
// ARGS: { space, profile?, file, title, desc, tags, dry? }
// Features: pre-upload deduplication, fullscreen loading mask clearing, inner scroll-container clicking,
// Ant Design offscreen dropdown alignment wait, <=4 tags, AI-generated author declaration.
const VERIFY_RE = /验证码|身份验证|安全验证|滑块|拖动下方拼图/;

async function guideOff(p) {
  for (let i = 0; i < 6; i++) {
    const lab = await p.evaluate(() => {
      const e = [...document.querySelectorAll('div[class*="_button-primary"], button')].find(
        (d) => d.offsetParent && /^(下一步|立刻体验|我知道了|知道了|完成)$/.test(d.innerText.trim())
      );
      return e ? e.innerText.trim() : null;
    });
    if (!lab) break;
    await p.click(`text="${lab}"`, { label: "dismiss guide" }).catch(() => {});
    await sleep(800, 1500);
  }
  await p.evaluate(() => {
    document.getElementById("react-joyride-portal")?.remove();
    document.querySelectorAll(".react-joyride__spotlight,.react-joyride__overlay").forEach((e) => e.remove());
  });
}

async function clearMask(p) {
  for (let i = 0; i < 10; i++) {
    const on = await p.evaluate(() =>
      [...document.querySelectorAll(".el-loading-mask")].some((e) => getComputedStyle(e).display !== "none")
    );
    if (!on) return;
    await sleep(1800, 2200);
  }
  await p.evaluate(() => document.querySelectorAll(".el-loading-mask").forEach((e) => (e.style.display = "none")));
}

async function clickByText(p, selector, text, label) {
  const found = await p.evaluate(
    ({ selector, text }) => {
      const e = [...document.querySelectorAll(selector)].find((el) => !text || (el.innerText || "").includes(text));
      if (!e) return false;
      e.scrollIntoView({ block: "center" });
      return true;
    },
    { selector, text }
  );
  if (!found) throw new Error("Element not found: " + label);
  await sleep(400, 800);
  const b = await p.evaluate(
    ({ selector, text }) => {
      const e = [...document.querySelectorAll(selector)].find((el) => !text || (el.innerText || "").includes(text));
      if (!e) return null;
      const r = e.getBoundingClientRect();
      return {
        x: r.x + r.width * (0.35 + Math.random() * 0.3),
        y: r.y + r.height * (0.35 + Math.random() * 0.3),
        ok: r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= window.innerHeight,
      };
    },
    { selector, text }
  );
  if (!b || !b.ok) throw new Error("Element outside viewport: " + label);
  await p.mouse.move(b.x, b.y, { label });
  await sleep(120, 260);
  await p.mouse.click(b.x, b.y, { label });
}

async function alreadyPublished(p, title) {
  await go(p, "https://cp.kuaishou.com/article/manage/video");
  for (let i = 0; i < 10; i++) {
    await sleep(1500, 2500);
    const url = await p.url();
    const txt = await p.evaluate(() => document.body?.innerText || "");
    if (url.includes("passport.kuaishou.com") || txt.includes("立即登录")) return "login";
    if (/共\d+个作品/.test(txt)) return txt.includes(title);
  }
  return null;
}

try {
  const t = await openSpace(ARGS.space, ARGS.profile);
  const p = t.page("p1");
  const dup = await alreadyPublished(p, ARGS.title);
  if (dup === "login") {
    await t.handOff();
    result({ ok: false, reason: "快手登录失效，请重新扫码登录" });
  } else if (dup === true) {
    result({ ok: true, dedup: true, note: "作品管理已存在同标题作品，跳过重复发布" });
  } else if (dup === null) {
    result({ ok: false, reason: "作品管理未加载出来，无法确认是否已发过，未上传" });
  } else {
    await sleep(2000, 4000);
    await go(p, "https://cp.kuaishou.com/article/publish/video");
    await sleep(3000, 6000);
    const body0 = await p.evaluate(() => document.body?.innerText || "");
    if ((await p.url()).includes("passport.kuaishou.com") || body0.includes("立即登录")) {
      await t.handOff();
      result({ ok: false, reason: "快手登录失效，请重新扫码登录" });
    } else {
      let upReady = false;
      for (let i = 0; i < 2 && !upReady; i++) {
        upReady = await p
          .waitForSelector("input[type=file]", { timeout: 45000, state: "attached" })
          .then(() => true)
          .catch(() => false);
        if (!upReady && i === 0) {
          await p.reload({ waitUntil: "domcontentloaded", timeout: 60000 }).catch(() => {});
          await sleep(3000, 5000);
        }
      }
      if (!upReady) throw new Error("上传页两次均未加载出上传入口（file input）");
      await sleep(1000, 2500);
      await p.setInputFiles("input[type=file] >> nth=0", [ARGS.file]);

      let ready = false;
      for (let i = 0; i < 90; i++) {
        await sleep(2000, 2500);
        ready = await p.evaluate(() => !!document.querySelector("#work-description-edit"));
        if (ready) break;
      }
      if (!ready) {
        result({ ok: false, reason: "上传后表单未加载出来" });
      } else {
        await sleep(2000, 4000);
        await guideOff(p);
        await clearMask(p);

        // Single description box: Line 1 = title, Line 2 = desc + up to 4 tags
        await clickByText(p, "#work-description-edit", "", "focus description");
        await sleep(500, 1500);
        await p.keyboard.press("ControlOrMeta+a");
        await sleep(200, 500);
        await p.keyboard.press("Backspace");
        await sleep(500, 1000);
        await humanType(p, ARGS.title);
        await sleep(400, 900);
        await p.keyboard.press("Enter");
        await sleep(400, 900);
        if (ARGS.desc) await humanType(p, ARGS.desc + " ");
        for (const tag of (ARGS.tags || []).slice(0, 4)) {
          await humanType(p, "#" + String(tag).replace(/^#+/, ""));
          await sleep(1200, 1800);
          await p.keyboard.press("Space");
          await sleep(400, 900);
        }
        await sleep(1500, 3000);

        // Author declaration: AI-generated content (wait for rc-align dropdown to settle inside viewport)
        await clearMask(p);
        let aiOpt = null;
        for (let attempt = 0; attempt < 2 && !aiOpt; attempt++) {
          if (attempt > 0) {
            await p.keyboard.press("Escape");
            await sleep(400, 700);
          }
          await clickByText(p, "div.ant-select-selector", "为作品添加补充说明", "open author declaration");
          for (let i = 0; i < 20; i++) {
            await sleep(300, 500);
            aiOpt = await p.evaluate(() => {
              const e = [
                ...document.querySelectorAll(".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option"),
              ].find((el) => (el.innerText || "").includes("内容为AI生成"));
              if (!e) return null;
              const r = e.getBoundingClientRect();
              if (r.width <= 0 || r.height <= 0 || r.left < 0 || r.top < 0 || r.right > window.innerWidth || r.bottom > window.innerHeight) {
                return null;
              }
              return { x: r.x + r.width * (0.35 + Math.random() * 0.3), y: r.y + r.height * (0.35 + Math.random() * 0.3) };
            });
            if (aiOpt) break;
          }
        }
        if (!aiOpt) throw new Error("作者声明下拉选项「内容为AI生成」未进入视口");
        await sleep(200, 400);
        await p.mouse.move(aiOpt.x, aiOpt.y, { label: "pick AI generated" });
        await sleep(120, 260);
        await p.mouse.click(aiOpt.x, aiOpt.y, { label: "pick AI generated" });
        await sleep(800, 1500);

        // Wait for upload completion
        let upOk = false;
        let upFail = false;
        for (let i = 0; i < 120; i++) {
          const s = await p.evaluate(() => ({
            ing: document.body.innerText.includes("上传中"),
            fail: document.body.innerText.includes("上传失败"),
          }));
          if (s.fail) { upFail = true; break; }
          if (!s.ing) { upOk = true; break; }
          await sleep(2000, 3000);
        }
        await guideOff(p);
        const form = await p.evaluate(() => ({
          desc: document.querySelector("#work-description-edit")?.innerText || "",
          decl: [...document.querySelectorAll(".ant-select-selection-item")].map((e) => e.textContent).join("|"),
        }));
        if (upFail || !upOk) {
          result({ ok: false, reason: upFail ? "视频上传失败" : "视频持续上传中，超时" });
        } else if (!form.desc.includes(ARGS.title) || !form.decl.includes("内容为AI生成")) {
          result({ ok: false, reason: "表单核对未通过，未点发布：" + JSON.stringify(form).slice(0, 200) });
        } else if (dryStop({ form })) {
          // dry-run complete
        } else {
          await sleep(5000, 15000);
          await clearMask(p);
          await p.evaluate(() => document.querySelector('div[class*="_edit-section-btns"]')?.scrollIntoView({ block: "center" }));
          await sleep(1000, 2000);
          const r = await p.evaluate(() => {
            const b = document.querySelector('div[class*="_edit-section-btns"] > div[class*="_button-primary"]');
            if (!b) return { t: "" };
            const rect = b.getBoundingClientRect();
            return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, t: b.innerText.trim() };
          });
          if (r.t !== "发布") {
            result({ ok: false, reason: "未找到发布按钮" });
          } else {
            await p.mouse.click(r.x, r.y, { label: "publish video" });
            let done = false;
            let verify = false;
            let confirmed = false;
            for (let i = 0; i < 40; i++) {
              await sleep(2000, 3000);
              if ((await p.url()).includes("/article/manage")) { done = true; break; }
              const s = await p.evaluate(
                (re) => ({
                  verify: new RegExp(re).test(document.body.innerText),
                  confirm: !!document.querySelector(".ant-modal-confirm-centered .ant-btn-primary"),
                }),
                VERIFY_RE.source
              );
              if (s.verify) { verify = true; break; }
              if (s.confirm && !confirmed) {
                await p.click(".ant-modal-confirm-centered .ant-btn-primary", { label: "confirm publish" }).catch(() => {});
                confirmed = true;
              }
            }
            if (done) result({ ok: true });
            else if (verify) {
              await t.handOff();
              result({ ok: false, reason: "快手触发人机/短信验证，请人工处理" });
            } else {
              result({ ok: false, reason: "点击发布后未跳转到作品管理，请核对后再重试" });
            }
          }
        }
      }
    }
  }
} catch (e) {
  result({ ok: false, reason: "脚本异常 " + String(e.message || e).slice(0, 200) });
}
