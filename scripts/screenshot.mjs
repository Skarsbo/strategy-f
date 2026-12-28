// Renders the app headless and saves screenshots to shots/.
//
//   npm run shot -- [--seed S] [--size N] [--ice] [--zoom] [--view X,Y,SCALE] [--river] [--touch]
//
// --ice turns on the ice-age glacier overlay.
//
// --touch emulates a phone (390×844, touch screen) instead of a desktop and
// exercises tap, double-tap, one-finger drag and two-finger pinch.
// --river saves an extra close-up of the largest river confluence
// (with --fall: of the highest waterfall instead).
// --zoom also exercises navigation (wheel zoom toward a point, middle-drag pan)
// and saves a second, zoomed-in screenshot with a hovered tile.
// Uses the system Chromium (CHROMIUM env var to override).

import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : dflt;
};
const seed = opt('seed', 'strategy');
const size = opt('size', '275');
const mode = opt('mode', null);
const week = opt('week', null);
// --year Y: year Y (1–500) of the settlers' story; with --week, that week of it.
const year = opt('year', null);
const species = opt('species', null);
const resource = opt('resource', null);
const land = opt('land', null);
// --travel M: means of travel in the travel mode (foot, ski, horse, boat, ship); --from Q,R and --to Q,R choose tiles.
const travel = opt('travel', null);
const from = opt('from', null);
const to = opt('to', null);
// --params K=V&K=V: further URL parameters (e.g. temp=2&swing=12; temp, swing, rain, cool, kyr
// change the game's fixed climate and ice age).
const extra = opt('params', null);
const iceOverlay = args.includes('--ice');
const zoom = args.includes('--zoom');
// --view X,Y,SCALE: also a screenshot centred on (X, Y) km at SCALE pixels per km.
const view = opt('view', null);
const river = args.includes('--river') || args.includes('--fall');
const fall = args.includes('--fall');
const touch = args.includes('--touch');

mkdirSync('shots', { recursive: true });
const server = await createServer({ server: { port: 0 }, logLevel: 'error' });
await server.listen();
const url = server.resolvedUrls.local[0];

const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM || '/usr/bin/chromium',
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
try {
  const page = await browser.newPage(
    touch
      ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true }
      : { viewport: { width: 1600, height: 1000 } },
  );
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

  await page.goto(`${url}?seed=${encodeURIComponent(seed)}&size=${size}${mode !== null ? `&mode=${mode}` : ''}${week !== null ? `&week=${week}` : ''}${year !== null ? `&year=${year}` : ''}${species !== null ? `&species=${species}` : ''}${resource !== null ? `&resource=${resource}` : ''}${land !== null ? `&land=${land}` : ''}${travel !== null ? `&travel=${travel}` : ''}${from !== null ? `&from=${from}` : ''}${to !== null ? `&to=${to}` : ''}${iceOverlay ? '&ice=1' : ''}${extra !== null ? `&${extra}` : ''}`);
  await page.waitForSelector('body[data-ready=true]', { timeout: 1200000 });
  await page.waitForTimeout(300);
  const base = `shots/${seed}-${size}${mode !== null ? `-${mode}` : ''}${species !== null ? `-${species}` : ''}${resource !== null ? `-${resource}` : ''}${land !== null ? `-${land}` : ''}${travel !== null ? `-${travel}` : ''}${from !== null ? '-from' : ''}${year !== null ? `-y${year}` : ''}${week !== null ? `-w${week}` : ''}${extra !== null ? `-${extra.replace(/[&=]/g, '_')}` : ''}${iceOverlay ? '-ice' : ''}${touch ? '-phone' : ''}`;
  await page.screenshot({ path: `${base}.png` });
  console.log(`saved ${base}.png`);

  if (touch) {
    const cdp = await page.context().newCDPSession(page);
    const touchEv = (type, points) =>
      cdp.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: points.map(([x, y], id) => ({ x, y, id })),
      });
    const state = () => page.evaluate(() => ({
      scale: +window.strategy.camera.scale.toFixed(3),
      center: window.strategy.camera.screenToWorld(195, 422),
      tile: document.getElementById('info-boxes').innerText.replace(/\s*\n\s*/g, ' | ') || null,
    }));
    const log = async (label) => console.log(label.padEnd(12), JSON.stringify(await state()));
    await log('start');

    // Pinch out: fingers 100 px → 300 px apart around the screen centre.
    await touchEv('touchStart', [[145, 422], [245, 422]]);
    for (let k = 1; k <= 10; k++) {
      const h = 50 + 10 * k;
      await touchEv('touchMove', [[195 - h, 422], [195 + h, 422]]);
    }
    await touchEv('touchEnd', []);
    await log('pinch x3');

    // One-finger drag 150 px left.
    await touchEv('touchStart', [[300, 600]]);
    for (let k = 1; k <= 10; k++) await touchEv('touchMove', [[300 - 15 * k, 600]]);
    await touchEv('touchEnd', []);
    await log('drag');

    // Tap: inspect the tile under the finger. (A tall info box may cover the middle of the screen.)
    await page.touchscreen.tap(195, 422);
    await page.waitForTimeout(400); // longer than the double-tap window
    await log('tap');

    // Double-tap: zoom in ×2.
    // Sent straight through CDP. Software GL can stall the page long enough to
    // push the second tap outside the double-tap window, so allow a few attempts.
    const before = (await state()).scale;
    for (let attempt = 0; attempt < 3; attempt++) {
      for (let k = 0; k < 2; k++) {
        await touchEv('touchStart', [[195, 422]]);
        await touchEv('touchEnd', []);
      }
      if ((await state()).scale > before * 1.5) break;
      await page.waitForTimeout(400);
      // A missed double-tap counted as two taps, toggling the selection twice: no net change.
    }
    await log('double-tap');

    await page.waitForTimeout(200);
    await page.screenshot({ path: `${base}-gestures.png` });
    console.log(`saved ${base}-gestures.png`);

    // Tap the info toggles: only one box is open at a time, and tapping it again closes it.
    const pressed = () => page.evaluate(() =>
      [...document.querySelectorAll('#info-toggles button[aria-pressed="true"]')].map((b) => b.textContent).join(', ') || 'none');
    for (const id of ['climate', 'climate', 'resources', 'land', 'travel', 'people']) {
      await page.tap(`#info-${id}`);
      await page.waitForTimeout(50);
      console.log(`tap ${id.padEnd(9)}`, await pressed());
    }
    await page.screenshot({ path: `${base}-info.png` });
    console.log(`saved ${base}-info.png`);

    await page.click('#panel-toggle');
    await page.waitForTimeout(100);
    await page.screenshot({ path: `${base}-panel.png` });
    console.log(`saved ${base}-panel.png`);
  }

  if (zoom) {
    // Zoom toward a point right of centre, then pan with the middle button.
    await page.mouse.move(1000, 500);
    for (let i = 0; i < 6; i++) await page.mouse.wheel(0, -300);
    await page.mouse.move(800, 500);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(600, 400, { steps: 8 });
    await page.mouse.up({ button: 'middle' });
    await page.mouse.move(800, 500);
    await page.waitForTimeout(200);
    const info = await page.evaluate(() => ({
      scale: window.strategy.camera.scale,
      hovered: window.strategy.hovered,
      tile: document.getElementById('info-boxes').innerText.replace(/\s*\n\s*/g, ' | '),
    }));
    console.log('after zoom/pan:', JSON.stringify(info));
    await page.screenshot({ path: `${base}-zoom.png` });
    console.log(`saved ${base}-zoom.png`);
  }

  if (view !== null) {
    const [vx, vy, vs] = view.split(',').map(Number);
    await page.evaluate(([x, y, scale]) => {
      const { camera } = window.strategy;
      camera.zoomAt(800, 500, scale / camera.scale);
      camera.centerOn(x, y);
      window.strategy.view.setScale(camera.scale);
    }, [vx, vy, vs]);
    await page.waitForTimeout(200);
    await page.screenshot({ path: `${base}-view.png` });
    console.log(`saved ${base}-view.png`);
  }

  if (river) {
    await page.evaluate((fall) => {
      const { camera, map: gen } = window.strategy;
      const m = gen.map;
      const minFlow = gen.params.riverMinFlow;
      // Tile with the most river inflows, ties broken by flow.
      let best = -1;
      let bestScore = -1;
      for (let j = 0; j < m.count; j++) {
        if (m.waterBody[j] !== 0) continue;
        let n = 0;
        for (let d = 0; d < 6; d++) {
          const i = m.neighbors[j * 6 + d];
          if (i >= 0 && m.downstream[i] === j && m.flow[i] >= minFlow) n++;
        }
        const score = fall ? m.waterfall[j] : n * 1e6 + m.flow[j];
        if (score > bestScore) [best, bestScore] = [j, score];
      }
      const size = gen.params.tileSizeKm / Math.sqrt(3);
      const x = size * (Math.sqrt(3) * m.q[best] + (Math.sqrt(3) / 2) * m.r[best]);
      const y = size * 1.5 * m.r[best];
      camera.zoomAt(800, 500, 6 / camera.scale);
      camera.centerOn(x, y);
      window.strategy.view.setScale(camera.scale);
    }, fall);
    await page.waitForTimeout(200);
    const name = `${base}-${fall ? 'fall' : 'river'}.png`;
    await page.screenshot({ path: name });
    console.log(`saved ${name}`);
  }

  if (errors.length) {
    console.error('page errors:\n' + errors.join('\n'));
    process.exitCode = 1;
  }
} finally {
  await browser.close();
  await server.close();
}
