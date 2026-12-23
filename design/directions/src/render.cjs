// Screenshots every mockup and reports overflow, small touch targets and missing fonts.
// Usage: node render.cjs [filter]
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');

const plan = {
  '1-invitation-a': ['m', 'd'], '2-invitation-b': ['m', 'd'], '3-rsvp': ['m'], '4-home': ['m', 'd'],
  '5-guests': ['d', 'm'], '6-hall': ['d', 'm'], '7-studio': ['d'], '8-landing': ['d', 'm'],
};
// Screens that are a fixed app frame; the others are captured full page.
const framed = new Set(['6-hall-d', '6-hall-m', '7-studio-d', '4-home-m', '1-invitation-a-d', '2-invitation-b-d', '4-home-d', '5-guests-d', '5-guests-m']);

(async () => {
  const filter = process.argv[2] || '';
  const browser = await chromium.launch();
  for (const d of ['d1', 'd2']) {
    const out = path.join(__dirname, '..', d === 'd1' ? 'direction-1' : 'direction-2');
    fs.mkdirSync(out, { recursive: true });
    for (const [name, sizes] of Object.entries(plan)) {
      for (const s of sizes) {
        const id = `${d}-${name}-${s}`;
        if (!id.includes(filter)) continue;
        const mobile = s === 'm';
        const ctx = await browser.newContext({
          viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
          deviceScaleFactor: mobile ? 2 : 1,
        });
        const page = await ctx.newPage();
        await page.goto('file://' + path.join(__dirname, 'html', `${d}-${name}.html`));
        await page.evaluate(() => document.fonts.ready);
        const report = await page.evaluate((isMobile) => {
          const r = { overflow: document.documentElement.scrollWidth - window.innerWidth, small: [], clipped: [], fonts: [] };
          if (isMobile) {
            for (const el of document.querySelectorAll('a, button, input, select, textarea, label.choice')) {
              const b = el.getBoundingClientRect();
              if (!b.width || !b.height || el.closest('[inert]')) continue;
              if (b.height < 43.5 || b.width < 43.5) r.small.push(`${el.className || el.tagName}:${Math.round(b.width)}x${Math.round(b.height)}`);
            }
          }
          for (const el of document.querySelectorAll('body *')) {
            if (el.closest('svg, [inert]')) continue;
            const cs = getComputedStyle(el);
            if (cs.overflow === 'hidden' && el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0 && !el.hasAttribute('data-bleed')) r.clipped.push(el.className || el.tagName);
          }
          document.fonts.forEach((f) => { if (f.status === 'error') r.fonts.push(f.family); });
          return r;
        }, mobile);
        // Sticky bars must sit at the end of the document in a full-page capture.
        if (name === '3-rsvp') await page.setViewportSize({ width: 390, height: await page.evaluate(() => document.documentElement.scrollHeight) });
        await page.screenshot({ path: path.join(out, `${name}-${mobile ? 'mobile' : 'desktop'}.png`), fullPage: !framed.has(`${name}-${s}`), animations: 'disabled' });
        const bad = report.overflow > 0 || report.small.length || report.clipped.length || report.fonts.length;
        console.log(id, bad ? JSON.stringify(report).slice(0, 600) : 'ok');
        await ctx.close();
      }
    }
  }
  await browser.close();
})();
