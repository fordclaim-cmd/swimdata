const { chromium } = require("playwright");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  let p = await browser.newPage();
  await p.goto("https://www.onepolerapp.com/", { waitUntil: "networkidle", timeout: 60000 });
  await sleep(1200);
  const homeInfo = await p.evaluate(() => {
    const ids = Array.from(document.querySelectorAll("[id]")).map((e) => e.id);
    const heads = Array.from(document.querySelectorAll("h2,h3,h4")).map((h) => h.tagName + ":" + h.innerText.trim().slice(0, 70));
    const clickables = Array.from(document.querySelectorAll("button,[role],a")).filter((el) => el.offsetParent !== null && el.innerText && /truck/i.test(el.innerText)).map((el) => el.tagName + "#" + el.getAttribute("role") + "|" + String(el.className).slice(0, 40) + "|" + el.innerText.trim().slice(0, 40));
    const t = document.querySelector("table");
    const tbl = !t ? null : { headerCells: Array.from(t.rows[0].cells).map((c) => c.innerText.trim().slice(0, 28)), bodyRows: t.tBodies[0] ? t.tBodies[0].rows.length : null, firstCol: Array.from(t.querySelectorAll("tbody tr")).map((r) => r.cells[0].innerText.trim().slice(0, 24)) };
    const outcomeEls = Array.from(document.querySelectorAll("*")).filter((el) => el.children.length === 0 && el.innerText && /outcome/i.test(el.innerText)).map((el) => el.innerText.trim().slice(0, 70));
    return { ids: ids.slice(0, 40), heads: heads.slice(0, 30), truckClickables: clickables.slice(0, 8), table: tbl, outcomeEls: outcomeEls.slice(0, 5) };
  });
  console.log("HOME=" + JSON.stringify(homeInfo, null, 1));
  await p.close();
  p = await browser.newPage();
  const resp = [];
  p.on("response", (r) => { if (r.status() >= 400) resp.push(r.status() + " " + r.url().slice(0, 140)); });
  await p.goto("https://www.onepolerapp.com/auth", { waitUntil: "networkidle", timeout: 60000 });
  await p.getByLabel(/email/i).first().fill("wrong.user@example.com");
  await p.getByLabel(/password/i).first().fill("definitely-wrong-password");
  await p.getByRole("button", { name: /sign\s?in/i }).first().click();
  await sleep(7000);
  const authInfo = await p.evaluate(() => {
    const alerts = Array.from(document.querySelectorAll("[role=alert], .destructive, [class*=error], [class*=destructive], [class*=red]")).map((e) => e.tagName + "|" + e.innerText.trim().slice(0, 130)).filter((s) => s.split("|")[1]);
    const lines = document.body.innerText.split("\n").filter((l) => /incorrect|invalid|wrong|failed|could not|error|try again/i.test(l)).slice(0, 10);
    return { alerts: alerts.slice(0, 10), matchingLines: lines };
  });
  console.log("AUTH=" + JSON.stringify(authInfo, null, 1));
  console.log("AUTH_RESP_4XX=" + JSON.stringify(resp));
  await browser.close();
  process.exit(0);
})().catch((e) => { console.log("FATAL " + String(e).slice(0, 300)); process.exit(1); });
