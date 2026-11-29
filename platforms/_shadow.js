// Shadow DOM mouse-trajectory click helper (used for micro-frontend hosts like wujie-app).
async function srRect(p, sel, text) {
  return await p.evaluate(
    ([sel, text]) => {
      const host = document.querySelector("wujie-app");
      const sr = host && host.shadowRoot;
      if (!sr) return null;
      const els = [...sr.querySelectorAll(sel)].filter((e) => {
        const r = e.getBoundingClientRect();
        return (
          r.width > 0 &&
          r.height > 0 &&
          (!text ||
            (e.innerText || "").trim() === text ||
            e.placeholder === text ||
            e.getAttribute("data-placeholder") === text)
        );
      });
      const e = els[els.length - 1];
      if (!e) return null;
      e.scrollIntoView({ block: "center" });
      const r = e.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height };
    },
    [sel, text]
  );
}

async function humanClick(p, sel, text) {
  const r = await srRect(p, sel, text);
  if (!r) throw new Error("Shadow element not found: " + sel + " " + (text || ""));
  await sleep(300, 700);
  const r2 = await srRect(p, sel, text);
  if (!r2) throw new Error("Shadow element disappeared: " + sel + " " + (text || ""));
  const x = r2.x + r2.w * (0.3 + Math.random() * 0.4);
  const y = r2.y + r2.h * (0.3 + Math.random() * 0.4);
  await p.mouse.move(x, y, { steps: 8 + Math.floor(Math.random() * 10) });
  await sleep(120, 400);
  await p.mouse.click(x, y);
}
