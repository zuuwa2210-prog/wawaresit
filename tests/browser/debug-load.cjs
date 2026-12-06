// Debug helper: loads the app once and prints page errors and visible text.
const puppeteer = require(process.env.PUPPETEER_CORE || 'puppeteer-core');
(async () => {
  const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--disable-gpu'] });
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.log('pageerror:', e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/404/.test(m.text())) console.log('console:', m.text()); });
  await page.evaluateOnNewDocument(() => { localStorage.setItem('wawa.lang', 'en'); });
  await page.goto(process.env.WAWA_URL || 'http://localhost:8766/index.html', { waitUntil: 'networkidle0' });
  await new Promise((r) => setTimeout(r, 1500));
  console.log('TEXT:', (await page.evaluate(() => document.body.innerText)).slice(0, 400));
  console.log('ROOT HTML LENGTH:', await page.evaluate(() => document.getElementById('root').innerHTML.length));
  await browser.close();
})().catch((e) => { console.error('crash', e.message); process.exit(2); });
