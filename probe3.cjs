const { chromium } = require("playwright");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const p = await browser.newPage({ viewport: { width: 1366, height: 900 } });
  const resp = [];
  p.on("response", (r) => { if (r.status() >= 400) resp.push(r.status() + " " + r.url().slice(0, 120)); });
  await p.goto("https://www.onepolerapp.com/auth", { waitUntil: "networkidle", timeout: 60000 });
  const btnNames = await p.evaluate(() => Array.from(document.querySelectorAll("button")).map((b) => b.innerText.trim()).filter(Boolean));
  console.log("BUTTONS=" + JSON.stringify(btnNames));
  await p.getByLabel(/email/i).first().fill("wrong.user@example.com");
  await p.getByLabel(/password/i).first().fill("definitely-wrong-password");
  await p.getByRole("button", { name: "Sign in", exact: true }).click();
  let appeared = false;
  try { await p.getByText("Incorrect email or password. Please try again.").first().waitFor({ state: "visible", timeout: 10000 }); appeared = true; } catch (e) {}
  console.log("INLINE_ERROR_APPEARED=" + appeared);
  await sleep(500);
  if (appeared) {
    const geo = await p.evaluate(() => {
      function topOf(el) { return Math.round(el.getBoundingClientRect().top); }
      let errEl = null;
      document.querySelectorAll("*").forEach((el) => { if (!errEl && el.children.length === 0 && /incorrect email or password/i.test(el.textContent || "")) errEl = el; });
      let box = errEl; for (let i = 0; i < 5 && box && box.parentElement; i++) { const cs = getComputedStyle(box); if (cs.backgroundColor && cs.backgroundColor !== "rgba(0, 0, 0, 0)") break; box = box.parentElement; }
      let rem = null; document.querySelectorAll("label,span,div").forEach((el) => { if (!rem && el.children.length === 0 && /remember me/i.test(el.textContent || "")) rem = el; });
      let btn = null; document.querySelectorAll("button").forEach((b) => { if (!btn && b.innerText.trim() === "Sign in") btn = b; });
      return { errTop: box ? topOf(box) : null, remTop: rem ? topOf(rem) : null, btnTop: btn ? topOf(btn) : null, color: box ? getComputedStyle(box).color : "", cls: box ? String(box.className).slice(0, 90) : "" };
    });
    console.log("GEO=" + JSON.stringify(geo));
  } else {
    const lines = await p.evaluate(() => document.body.innerText.split("\n").filter((l) => /incorrect|invalid|error|try again|failed/i.test(l)).slice(0, 8));
    console.log("NO_INLINE_LINES=" + JSON.stringify(lines));
  }
  console.log("RESP4XX=" + JSON.stringify(resp));
  const p2 = await browser.newPage();
  await p2.goto("https://www.onepolerapp.com/", { waitUntil: "networkidle", timeout: 60000 });
  await sleep(1000);
  const tabs = await p2.evaluate(() => Array.from(document.querySelectorAll("*")).filter((el) => el.children.length === 0 && /^(office|truck|homeowner)s?$/i.test((el.innerText || "").trim())).map((el) => el.tagName + "|" + String(el.className).slice(0, 60) + "|parent:" + String(el.parentElement.className).slice(0, 50)));
  console.log("TAB_CANDIDATES=" + JSON.stringify(tabs));
  await browser.close();
  process.exit(0);
})().catch((e) => { console.log("FATAL " + String(e).slice(0, 300)); process.exit(1); });
