const { chromium } = require("playwright");
const BASE = "https://www.onepolerapp.com";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const report = {};
  async function ctx() {
    const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
    const errs = [];
    page.on("console", (m) => { if (m.type() === "error") errs.push("[console] " + m.text().slice(0, 200)); });
    page.on("pageerror", (e) => errs.push("[pageerror] " + String(e).slice(0, 200)));
    page.on("requestfailed", (r) => { const u = r.url(); if (u.indexOf("favicon") === -1) errs.push("[reqfail] " + u.slice(0, 130)); });
    return { page: page, errs: errs };
  }
  { const c = await ctx(); const page = c.page; const errs = c.errs;
    await page.goto(BASE + "/", { waitUntil: "networkidle", timeout: 60000 });
    await sleep(1500);
    const text = await page.evaluate(() => document.body.innerText);
    const low = text.toLowerCase();
    report.home = {
      title: await page.title(),
      hero_h1: (await page.locator("h1").first().innerText().catch(() => "(none)")).slice(0, 110),
      builtByOperators: low.includes("built by operators"),
      tabs_office_truck_homeowner: ["office", "truck", "homeowner"].map((w) => low.includes(w)),
      outcomesWord: low.includes("outcome"),
      faqHeading: low.includes("questions pool owners actually ask"),
      planTeaserPriceLike: /(\$\d+|\/mo|per month)/i.test(text),
      comparisonTable: await page.evaluate(() => { let best = null; document.querySelectorAll("table").forEach((t) => { const rows = t.querySelectorAll("tr").length; const cols = t.rows[0] ? t.rows[0].cells.length : 0; if (!best || rows > best.rows) best = { rows: rows, cols: cols }; }); return best; }),
      signupCtas: await page.evaluate(() => Array.from(document.querySelectorAll("a")).filter((a) => /sign\s?up|get started|start/i.test(a.innerText)).map((a) => a.innerText.trim()).slice(0, 6)),
      errors: errs
    };
    try {
      const truckTab = page.getByRole("tab", { name: /truck/i }).first();
      if ((await truckTab.count()) > 0) { await truckTab.click(); await sleep(700); report.home.truckTabActivates = true; }
      else {
        const btn = page.getByRole("button", { name: /truck/i }).first();
        if ((await btn.count()) > 0) { await btn.click(); await sleep(700); report.home.truckButtonActivates = true; }
        else report.home.tabInteraction = "no tab or button matching Truck";
      }
    } catch (e) { report.home.tabInteraction = "ERR " + String(e).slice(0, 100); }
    await page.close();
  }
  { const c = await ctx(); const page = c.page; const errs = c.errs;
    await page.goto(BASE + "/pricing", { waitUntil: "networkidle", timeout: 60000 });
    await sleep(1200);
    const text = await page.evaluate(() => document.body.innerText);
    const pricesBefore = text.match(/\$\d+/g) || [];
    let toggled = "control-not-found";
    const cand = page.locator("button", { hasText: /annual|yearly/i }).first();
    if ((await cand.count()) > 0) { await cand.click(); await sleep(900); toggled = "annual-button-clicked"; }
    else {
      const sw = page.getByRole("switch").first();
      if ((await sw.count()) > 0) { await sw.click(); await sleep(900); toggled = "switch-clicked"; }
    }
    const text2 = await page.evaluate(() => document.body.innerText);
    const pricesAfter = text2.match(/\$\d+/g) || [];
    report.pricing = {
      headings: await page.evaluate(() => Array.from(document.querySelectorAll("h1,h2,h3")).map((h) => h.innerText.trim()).slice(0, 12)),
      mentionsMonthly: /monthly/i.test(text),
      mentionsAnnual: /annual|yearly/i.test(text),
      toggleResult: toggled,
      pricesBefore: pricesBefore.slice(0, 8),
      pricesAfterToggle: pricesAfter.slice(0, 8),
      pricesChanged: JSON.stringify(pricesBefore) !== JSON.stringify(pricesAfter),
      planCardCount: await page.evaluate(() => document.querySelectorAll('[class*="card"], [class*="plan"]').length),
      errors: errs
    };
    await page.close();
  }
  { const c = await ctx(); const page = c.page; const errs = c.errs;
    await page.goto(BASE + "/signup", { waitUntil: "networkidle", timeout: 60000 });
    await sleep(1200);
    const t1 = await page.evaluate(() => document.body.innerText);
    report.signup = { step1_progress: (t1.match(/Step\s*\d+\s*of\s*\d+/i) || ["(none)"])[0], step1_hasPlanWords: /(starter|pro|growth|basic|free|plan)/i.test(t1) };
    try {
      const opt = page.locator('[role="radio"], input[type="radio"]').first();
      if ((await opt.count()) > 0) await opt.check({ force: true }).catch(async () => { await opt.click({ force: true }); });
    } catch (e) {}
    const cont = page.getByRole("button", { name: /continue|next/i }).first();
    if ((await cont.count()) > 0) { await cont.click().catch((e) => { report.signup.continueError = String(e).slice(0, 140); }); await sleep(1600); }
    else report.signup.continueButtonMissing = true;
    const t2 = await page.evaluate(() => document.body.innerText);
    report.signup.step2_progress = (t2.match(/Step\s*\d+\s*of\s*\d+/i) || ["(none)"])[0];
    const pairs = [["company", /company|business/i], ["name", /full name|your name|first name/i], ["email", /email/i], ["password", /password/i]];
    const labelCounts = {};
    for (const p of pairs) { labelCounts[p[0]] = await page.getByLabel(p[1]).count(); }
    report.signup.step2_labelCounts = labelCounts;
    report.signup.step2_labelsOnPage = await page.evaluate(() => Array.from(document.querySelectorAll("label")).map((l) => l.innerText.trim()).filter(Boolean).slice(0, 16));
    report.signup.step2_inputTypes = await page.evaluate(() => Array.from(document.querySelectorAll("input")).map((i) => i.type).join(","));
    report.signup.step2_termsCheckbox = await page.evaluate(() => Array.from(document.querySelectorAll("label")).some((l) => /terms|agree/i.test(l.innerText)));
    report.signup.errors = errs;
    await page.close();
  }
  { const c = await ctx(); const page = c.page; const errs = c.errs;
    await page.goto(BASE + "/auth", { waitUntil: "networkidle", timeout: 60000 });
    await sleep(1000);
    report.auth = {
      hasEmailField: (await page.getByLabel(/email/i).count()) > 0,
      hasPasswordField: (await page.getByLabel(/password/i).count()) > 0,
      hasRememberMe: /remember me/i.test(await page.evaluate(() => document.body.innerText))
    };
    await page.getByLabel(/email/i).first().fill("wrong.user@example.com");
    await page.getByLabel(/password/i).first().fill("definitely-wrong-password");
    await page.getByRole("button", { name: /sign\s?in/i }).first().click();
    let appeared = false;
    try { await page.getByText(/incorrect email or password\. please try again\./i).first().waitFor({ state: "visible", timeout: 9000 }); appeared = true; } catch (e) {}
    report.auth.inlineErrorAppeared = appeared;
    if (appeared) {
      const geo = await page.evaluate(() => {
        function topOf(el) { return el.getBoundingClientRect().top; }
        let errEl = null;
        document.querySelectorAll("*").forEach((el) => { if (!errEl && el.children.length === 0 && /incorrect email or password/i.test(el.textContent || "")) errEl = el; });
        let box = errEl;
        for (let i = 0; i < 5 && box && box.parentElement; i++) { const cs = getComputedStyle(box); if (cs.backgroundColor && cs.backgroundColor !== "rgba(0, 0, 0, 0)") break; box = box.parentElement; }
        let rememberEl = null, btnEl = null;
        document.querySelectorAll("label,span,div").forEach((el) => { if (!rememberEl && el.children.length === 0 && /remember me/i.test(el.textContent || "")) rememberEl = el; });
        document.querySelectorAll("button").forEach((b) => { if (!btnEl && /sign\s?in/i.test(b.innerText)) btnEl = b; });
        return { errTop: box ? topOf(box) : null, rememberTop: rememberEl ? topOf(rememberEl) : null, btnTop: btnEl ? topOf(btnEl) : null, color: box ? getComputedStyle(box).color : null, bg: box ? getComputedStyle(box).backgroundColor : null, cls: box ? String(box.className || "").slice(0, 90) : null };
      });
      report.auth.errorGeometry = geo;
      report.auth.betweenRememberAndSignIn = geo.errTop != null && geo.rememberTop != null && geo.btnTop != null && geo.errTop > geo.rememberTop && geo.errTop < geo.btnTop;
      report.auth.redStyled = /rgb\((1[5-9]\d|2\d\d),\s*([0-9]|[1-7]\d),/.test(geo.color || "") || /destructive|red-?\d?/i.test(geo.cls || "");
    }
    report.auth.errors = errs;
    await page.close();
  }
  { const c = await ctx(); const page = c.page; const errs = c.errs;
    await page.goto(BASE + "/privacy", { waitUntil: "networkidle", timeout: 60000 });
    await sleep(800);
    report.privacy = { title: await page.title(), bodyChars: (await page.evaluate(() => document.body.innerText)).length, h1: (await page.locator("h1").first().innerText().catch(() => "(none)")).slice(0, 80), errors: errs };
    await page.close();
  }
  { const c = await ctx(); const page = c.page; const errs = c.errs;
    await page.goto(BASE + "/terms", { waitUntil: "networkidle", timeout: 60000 });
    await sleep(800);
    const terrs = errs.slice();
    report.terms = { title: await page.title(), bodyChars: (await page.evaluate(() => document.body.innerText)).length, h1: (await page.locator("h1").first().innerText().catch(() => "(none)")).slice(0, 80), errors: terrs };
    await page.goto(BASE + "/#features", { waitUntil: "networkidle", timeout: 60000 });
    await sleep(2000);
    const info = await page.evaluate(() => {
      const f = document.getElementById("features");
      return { scrollY: Math.round(window.scrollY), featuresExists: !!f, rectTop: f ? Math.round(f.getBoundingClientRect().top) : null, innerHeight: window.innerHeight };
    });
    report.hashFeatures = Object.assign({}, info, { scrolledToFeatures: info.featuresExists && (info.scrollY > 40 || (info.rectTop != null && info.rectTop >= -60 && info.rectTop < info.innerHeight * 0.6)) });
    report.hashFeatures.errors = errs;
    await page.close();
  }
  console.log("===E2E_JSON_BEGIN===");
  console.log(JSON.stringify(report, null, 1));
  console.log("===E2E_JSON_END===");
  await browser.close();
  process.exit(0);
})().catch((e) => { console.log("FATAL " + String(e).slice(0, 400)); process.exit(1); });
