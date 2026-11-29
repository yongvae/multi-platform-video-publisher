// WeChat Channels (微信视频号) Creator Center adapter.
// ARGS: { space, profile?, file, title, desc, tags, at? ("YYYY-MM-DD HH:MM"), screenshot_dir?, dry? }
// Features: Wujie Shadow DOM humanClick, native cloud scheduled publishing (`at`) to survive ~24h web login expiry,
// short-title sanitization (6-16 chars), IP-location hiding, multi-stage login/risk checks.
const RISK = /风险|安全验证|验证码|滑块|操作频繁|异常|违规|限制发表|账号受限/;
const LOGIN_LOST = "视频号登录失效，需要重新扫码";

async function srText(p) {
  for (let i = 0; i < 15; i++) {
    const t = await p
      .evaluate(() => {
        if (!document.body) return null;
        const w = document.querySelector("wujie-app");
        const sr = w && w.shadowRoot;
        return (sr && (sr.querySelector("body") || sr).innerText) || document.body.innerText || "";
      })
      .catch(() => null);
    if (t !== null) return t;
    await sleep(1500, 2500);
  }
  return "";
}

function shortTitle(s) {
  let t = String(s || "")
    .replace(/[，,、～~!！。]/g, " ")
    .replace(/[^一-龥A-Za-z0-9《》“”：+?？%° ]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (t.length > 16) t = t.slice(0, 16).trim();
  while (t.length < 6) t += "呀";
  return t;
}

async function srVal(p, ph) {
  return await p.evaluate((ph) => {
    const sr = document.querySelector("wujie-app")?.shadowRoot;
    const i = sr?.querySelector(`input[placeholder="${ph}"]`);
    return i ? i.value : null;
  }, ph);
}

async function setPostTime(p, at) {
  const [d, hm] = at.split(" ");
  const [Y, M, D] = d.split("-").map(Number);
  const [h, m] = hm.split(":");
  await humanClick(p, ".post-time-wrap label", "定时");
  await sleep(900, 1600);
  await humanClick(p, "input", "请选择发表时间");
  await sleep(900, 1500);
  for (let i = 0; i < 3; i++) {
    const ym = await p.evaluate(() => {
      const sr = document.querySelector("wujie-app").shadowRoot;
      return [...sr.querySelectorAll(".post-time-wrap .weui-desktop-picker__panel__label")].map((x) => x.innerText.trim()).join("");
    });
    if (ym === `${Y}年${M}月`) break;
    await humanClick(p, ".post-time-wrap .weui-desktop-btn__icon__right");
    await sleep(700, 1200);
  }
  await humanClick(p, ".post-time-wrap table.weui-desktop-picker__table a:not(.weui-desktop-picker__faded):not(.weui-desktop-picker__disabled)", String(D));
  await sleep(700, 1300);
  await humanClick(p, "input", "请选择时间");
  await sleep(800, 1300);
  await humanClick(p, ".weui-desktop-picker__time__hour li", h);
  await sleep(500, 900);
  await humanClick(p, ".weui-desktop-picker__time__minute li", m);
  await sleep(500, 900);
  await humanClick(p, ".label", "发表时间");
  await sleep(700, 1200);
  return await srVal(p, "请选择发表时间");
}

async function hideLocation(p) {
  try {
    await humanClick(p, ".position-display-wrap");
    await sleep(1000, 1800);
    await humanClick(p, ".location-item", "不显示位置");
    await sleep(800, 1400);
  } catch (_) {}
}

async function alreadyPosted(p, desc) {
  await go(p, "https://channels.weixin.qq.com/platform/post/list");
  await sleep(6000, 9000);
  const key = String(desc || "").slice(0, 18);
  if (key.length < 6) return false;
  const txt = await srText(p);
  return txt.includes(key);
}

async function loggedOut(p) {
  return await p
    .evaluate(() => location.href.includes("login") || /登录视频号助手|扫码登录/.test((document.body?.innerText || "").slice(0, 3000)))
    .catch(() => false);
}

try {
  const t = await openSpace(ARGS.space, ARGS.profile);
  const p = t.page("p1");
  await p.evaluate(() => { window.onbeforeunload = null; }).catch(() => {});
  await go(p, "https://channels.weixin.qq.com/platform");
  await sleep(4000, 7000);

  if (await loggedOut(p)) {
    await t.handOff();
    result({ ok: false, reason: LOGIN_LOST });
  } else if ((await alreadyPosted(p, ARGS.desc)) && !(await loggedOut(p))) {
    result({ ok: true, dedup: true, note: "内容管理已存在同描述视频，跳过重复发布" });
  } else {
    await humanClick(p, "*", "发表视频").catch(async () => {
      await go(p, "https://channels.weixin.qq.com/platform/post/create");
    });
    await sleep(5000, 8000);
    let txt = await srText(p);

    if (await loggedOut(p)) {
      await t.handOff();
      result({ ok: false, reason: LOGIN_LOST });
    } else if (RISK.test(txt)) {
      await t.handOff();
      result({ ok: false, reason: "视频号出现风险/验证提示：" + (txt.match(RISK) || [""])[0] });
    } else {
      let hasInput = false;
      for (let i = 0; i < 2 && !hasInput; i++) {
        for (let k = 0; k < 16; k++) {
          hasInput = await p
            .evaluate(() => {
              const w = document.querySelector("wujie-app");
              const sr = w && w.shadowRoot;
              return !!((sr && sr.querySelector("input[type=file]")) || document.querySelector("input[type=file]"));
            })
            .catch(() => false);
          if (hasInput) break;
          await sleep(2000, 3000);
        }
        if (!hasInput && (await loggedOut(p))) break;
        if (!hasInput) {
          await go(p, "https://channels.weixin.qq.com/platform/post/create");
          await sleep(5000, 8000);
        }
      }

      if (!hasInput && (await loggedOut(p))) {
        await t.handOff();
        result({ ok: false, reason: LOGIN_LOST });
      } else if (!hasInput) {
        if (ARGS.screenshot_dir) await p.screenshot({ path: `${ARGS.screenshot_dir}/wx-noinput.png` }).catch(() => {});
        result({ ok: false, reason: "发表页 80 秒未出现上传框（已登录）" });
      } else {
        await p.setInputFiles("input[type=file]", [ARGS.file]);
        let up = false;
        for (let i = 0; i < 120; i++) {
          await sleep(2500, 3500);
          txt = await srText(p);
          if (RISK.test(txt)) break;
          up = await p.evaluate(() => {
            const sr = document.querySelector("wujie-app")?.shadowRoot;
            const b = sr && [...sr.querySelectorAll("button")].find((x) => x.innerText.trim() === "发表");
            return !!b && !b.className.includes("disabled") && !sr.querySelector(".ant-progress, .upload-progress");
          });
          if (up) break;
        }
        if (RISK.test(txt)) {
          await t.handOff();
          result({ ok: false, reason: "上传时出现风险/验证提示：" + (txt.match(RISK) || [""])[0] });
        } else if (!up) {
          result({ ok: false, reason: "视频上传 5 分钟未完成" });
        } else {
          await sleep(2000, 5000);
          await humanClick(p, ".input-editor");
          await sleep(600, 1500);
          if (ARGS.desc) await humanType(p, ARGS.desc + " ");
          await sleep(800, 2000);
          for (const tag of ARGS.tags || []) {
            await humanType(p, "#" + String(tag).replace(/^#+/, ""));
            await sleep(900, 1800);
            await p.keyboard.press("Space");
            await sleep(500, 1200);
          }
          await sleep(1500, 3500);

          await humanClick(p, "input", "填写短标题有机会获得更多流量");
          await sleep(500, 1200);
          await humanType(p, shortTitle(ARGS.title));
          await sleep(1200, 3000);

          await humanClick(p, "*", "选择视频标注");
          await sleep(1200, 2500);
          await humanClick(p, "*", "含AI生成内容");
          await sleep(1200, 2500);

          await hideLocation(p);

          let atOk = true;
          let atVal = null;
          if (ARGS.at) {
            atVal = await setPostTime(p, ARGS.at);
            atOk = atVal === ARGS.at;
          }

          txt = await srText(p);
          const labeled = !txt.includes("选择视频标注");
          let canPost = false;
          let err = "";
          for (let i = 0; i < 40; i++) {
            const s2 = await p.evaluate(() => {
              const sr = document.querySelector("wujie-app")?.shadowRoot;
              const b = sr && [...sr.querySelectorAll("button")].find((x) => x.innerText.trim() === "发表");
              const e = sr ? [...sr.querySelectorAll(".error-title")].map((x) => x.innerText).filter(Boolean).join("；") : "";
              return { ok: !!b && !b.className.includes("disabled"), e };
            });
            err = s2.e;
            if (s2.ok && !err) { canPost = true; break; }
            if (err) break;
            await sleep(3000, 4000);
          }
          if (ARGS.screenshot_dir) await p.screenshot({ path: `${ARGS.screenshot_dir}/wx-filled.png` }).catch(() => {});

          if (!atOk) {
            result({ ok: false, reason: `定时未设上：目标 ${ARGS.at}，实际 ${atVal}` });
          } else if (!labeled) {
            result({ ok: false, reason: "未选上「含AI生成内容」标注" });
          } else if (!canPost) {
            result({ ok: false, reason: "发表按钮不可点：" + (err || "视频可能仍在处理") });
          } else if (dryStop({ at: atVal })) {
            // dry-run complete
          } else {
            await sleep(6000, 15000);
            await humanClick(p, "button", "发表");
            let done = false;
            let risk = "";
            for (let i = 0; i < 40; i++) {
              await sleep(2000, 3000);
              const u = await p.evaluate(() => location.href);
              txt = await srText(p);
              if (RISK.test(txt)) { risk = (txt.match(RISK) || [""])[0]; break; }
              if (u.includes("/post/list") || txt.includes("发表成功")) { done = true; break; }
            }
            if (done) result(ARGS.at ? { ok: true, scheduled: ARGS.at } : { ok: true });
            else if (risk) {
              await t.handOff();
              result({ ok: false, reason: "点击发表后出现风险/验证提示：" + risk });
            } else {
              result({ ok: false, reason: "点击发表后未跳转到内容管理页" });
            }
          }
        }
      }
    }
  }
} catch (e) {
  result({ ok: false, reason: "脚本异常 " + String(e.message || e).slice(0, 200) });
}
