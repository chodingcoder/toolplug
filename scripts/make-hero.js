// Renders docs/hero.html to docs/hero.png (1280×640, the GitHub social preview size) with a local Chrome or Edge.
// Run: node scripts/make-hero.js
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const html = fileURLToPath(new URL('../docs/hero.html', import.meta.url));
const png = fileURLToPath(new URL('../docs/hero.png', import.meta.url));
const browsers = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].filter(Boolean);
const browser = browsers.find((b) => existsSync(/** @type {string} */ (b)));
if (!browser) {
  console.error('No Chrome or Edge found; set CHROME_PATH');
  process.exit(1);
}
const r = spawnSync(browser, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1', '--window-size=1280,640', `--screenshot=${png}`, pathToFileURL(html).href], { stdio: 'inherit' });
process.exit(r.status ?? 1);
