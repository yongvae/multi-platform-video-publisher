// Shared human-like browser primitives & resilient navigation helpers.
// Expected globals from the browser runtime (e.g., ego-browser nodejs):
//   listTaskSpaces, taskSpace, claimTaskSpace, takeOverTaskSpace, profiles
const sleep = (a, b) => new Promise((r) => setTimeout(r, a + Math.random() * (b - a)));

async function humanType(p, text) {
  for (const ch of String(text || "")) {
    await p.keyboard.type(ch);
    await sleep(60, 180);
    if (Math.random() < 0.08) await sleep(300, 900);
  }
}

function result(obj) {
  console.log("@@RESULT " + JSON.stringify(obj));
}

function dryStop(extra = {}) {
  if (!ARGS.dry) return false;
  result({ ok: true, dry: true, ...extra });
  return true;
}

// Reclaim or create a browser task space safely across ownership states.
// Handles spaces whose ownership reverted to "user" (which clears tab labels like "p1").
async function openSpace(name, profileId) {
  const s = (await listTaskSpaces()).find((x) => x.name === name);
  const opts = profileId ? { profileId } : {};
  const t = !s
    ? await taskSpace(name, opts)
    : s.ownership === "user"
      ? await claimTaskSpace(s.id)
      : s.ownership === "agentDelegatedToUser"
        ? await takeOverTaskSpace(s.id)
        : await taskSpace(s.id);
  const pages = await t.pages();
  if (!pages.some((x) => x.label === "p1")) {
    const tabs = await t.tabs();
    const unnamed = tabs.find((x) => !x.label);
    if (unnamed) await t.adopt(unnamed.page, { as: "p1" });
    else if (!pages.length) await t.newPage();
  }
  return t;
}

async function waitBody(p, rounds = 10) {
  for (let k = 0; k < rounds; k++) {
    if (await p.evaluate(() => !!document.body).catch(() => false)) return;
    await sleep(1000, 1500);
  }
}

// Resilient navigation for heavy creator SPAs.
// Avoids waiting for full "load" events blocked by telemetry/long-polling;
// escalates timeout across retries (60s -> 90s -> 120s) on slow networks.
async function go(p, url, ms = 60000, waitUntil = "domcontentloaded") {
  for (let i = 0; i < 3; i++) {
    const timeout = i === 0 ? ms : i === 1 ? Math.max(ms, 90000) : Math.max(ms, 120000);
    try {
      await p.goto(url, { timeout, waitUntil });
      if (waitUntil === "commit") await waitBody(p, 10);
      return;
    } catch (e) {
      const msg = String(e.message || e);
      if (/timed out|Timeout/i.test(msg) && /navigation committed/.test(msg)) {
        await waitBody(p, 15);
        return;
      }
      console.log(`go retry ${i + 1}/3 (${timeout}ms):`, msg.slice(0, 180));
      if (i === 2) throw e;
      await sleep(5000, 8000);
    }
  }
}

// Scroll element into viewport center, verify coordinates are inside viewport,
// then move mouse and click at a randomized point within the center band.
async function scrollClick(p, spec, label) {
  let found = false;
  for (let i = 0; i < 10; i++) {
    found = await p.evaluate(({ css, text, exact }) => {
      const list = [...document.querySelectorAll(css || "body *")].filter((e) => {
        const st = getComputedStyle(e);
        if (st.display === "none" || st.visibility === "hidden") return false;
        const r = e.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return false;
        if (!text) return true;
        const t = (e.innerText || "").trim();
        return exact ? t === text : t.includes(text);
      });
      const el = list.length ? (text ? list[list.length - 1] : list[0]) : null;
      if (!el) return false;
      el.scrollIntoView({ block: "center" });
      return true;
    }, spec);
    if (found) break;
    await sleep(400, 700);
  }
  if (!found) throw new Error("Element not found: " + label);
  await sleep(400, 800);
  const pos = await p.evaluate(({ css, text, exact }) => {
    const list = [...document.querySelectorAll(css || "body *")].filter((e) => {
      const st = getComputedStyle(e);
      if (st.display === "none" || st.visibility === "hidden") return false;
      const r = e.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return false;
      if (!text) return true;
      const t = (e.innerText || "").trim();
      return exact ? t === text : t.includes(text);
    });
    const el = list.length ? (text ? list[list.length - 1] : list[0]) : null;
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {
      x: r.x + r.width * (0.35 + Math.random() * 0.3),
      y: r.y + r.height * (0.35 + Math.random() * 0.3),
      ok:
        r.width > 0 &&
        r.height > 0 &&
        r.left >= 0 &&
        r.top >= 0 &&
        r.right <= window.innerWidth &&
        r.bottom <= window.innerHeight,
    };
  }, spec);
  if (!pos || !pos.ok) throw new Error("Element outside viewport: " + label);
  await p.mouse.move(pos.x, pos.y, { label });
  await sleep(120, 260);
  await p.mouse.click(pos.x, pos.y, { label });
}
