// Render the DMG background at 1x and 2x into scripts/dmg/: node scripts/dmg/render.cjs
// then: tiffutil -cathidpicheck scripts/dmg/background.png scripts/dmg/background@2x.png -out scripts/dmg/background.tiff
// Needs Playwright and a Chromium; set PLAYWRIGHT_CORE and CHROME if they are not in the default places.
const path = require('path');
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const out = __dirname;
(async () => {
  const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
  for (const scale of [1, 2]) {
    const page = await browser.newPage({ viewport: { width: 660, height: 420 }, deviceScaleFactor: scale });
    await page.goto('file://' + path.join(__dirname, 'background.html') );
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(out, scale === 1 ? 'background.png' : 'background@2x.png') });
    await page.close();
  }
  await browser.close();
})();
