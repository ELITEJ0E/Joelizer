import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright';

const port = 4199;
const server = spawn(process.execPath,
  ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(port)],
  { env: process.env, stdio: 'pipe' });
let output = '';
server.stdout.on('data', data => { output += String(data); });
server.stderr.on('data', data => { output += String(data); });
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;

try {
  let ready = false;
  for (let n = 0; n < 70; n++) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}/`)).ok) { ready = true; break; }
    } catch {}
    await sleep(250);
  }
  assert.ok(ready, 'Vite server did not start: ' + output);
  browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  page.setDefaultTimeout(20000);
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
  await page.evaluate(async () => {
    const modulePath = '/src/store/useStore.ts';
    const { useStore } = await import(/* @vite-ignore */ modulePath);
    useStore.getState().setActiveTab('lyrics');
  });
  const visibleArt = page.locator('[data-layout-preview-artwork]:visible');
  await visibleArt.first().waitFor({ state: 'visible' });
  await page.waitForFunction(() => Array.from(document.querySelectorAll<HTMLImageElement>('[data-layout-preview-artwork]'))
    .filter(img => img.getBoundingClientRect().width > 0)
    .every(img => img.complete && img.naturalWidth > 0));
  assert.ok(await visibleArt.first().evaluate(img => (img as HTMLImageElement).src.includes('/images/layout-preview-cover.svg')),
    'A new project must show bundled example artwork without a remote request');
  await page.getByRole('button', { name: /Kinetic Word Pop/ }).and(page.locator(":visible")).click();
  await page.getByRole('button', { name: 'Solid', exact: true }).and(page.locator(":visible")).click();
  const kineticHex = page.getByRole('textbox', { name: 'Kinetic lyric color hex' }).and(page.locator(":visible"));
  await kineticHex.fill('#7c3aed');
  await kineticHex.press('Enter');
  const kineticColor = await page.evaluate(async () => {
    const path = '/src/store/useLyricsVideoStore.ts';
    const { useLyricsVideoStore } = await import(/* @vite-ignore */ path);
    return useLyricsVideoStore.getState().kineticColor;
  });
  assert.equal(kineticColor, '#7c3aed');
  await page.getByRole('button', { name: 'Choose kinetic lyric color' }).and(page.locator(":visible")).click();
  const area = page.getByRole('group', { name: 'Color area' });
  await area.waitFor({ state: 'visible' });
  await area.click({ position: { x: 120, y: 55 } });
  await page.waitForFunction(async () => {
    const path = '/src/store/useLyricsVideoStore.ts';
    const { useLyricsVideoStore } = await import(/* @vite-ignore */ path);
    return useLyricsVideoStore.getState().kineticColor !== '#7c3aed';
  });
  await page.keyboard.press('Escape');
  const accentHex = page.getByRole('textbox', { name: 'Accent color hex' }).and(page.locator(":visible"));
  await accentHex.fill('#e53935');
  await accentHex.press('Enter');
  const accentColor = await page.evaluate(async () => {
    const path = '/src/store/useStore.ts';
    const { useStore } = await import(/* @vite-ignore */ path);
    return useStore.getState().visualizerSettings.color;
  });
  assert.equal(accentColor, '#e53935');
  await page.getByRole('button', { name: 'Advanced Settings', exact: true }).click();

  const tabs = page.getByRole('tablist', { name: 'Advanced video controls' });
  await tabs.waitFor({ state: 'visible' });
  assert.equal(await tabs.getByRole('tab').count(), 5,
    'Visualizer, Vinyl/Lyrics, Background, Overlay FX and Watermark share one strip');
  assert.equal(await page.locator('text=Browse backdrops').count(), 0,
    'Remove the old separate backdrop browser bar');

  const barHeight = await tabs.evaluate(el => el.closest('nav')?.getBoundingClientRect().height ?? 0);
  assert.ok(barHeight <= 38, 'Advanced settings tabs must use a compact single-line bar');
  assert.equal(await page.getByRole('button', { name: 'Scroll settings tabs right' }).count(), 0,
    'Remove the tall scroll arrows');
  const initialX = await tabs.evaluate(el => el.scrollLeft);
  await tabs.hover();
  await page.mouse.wheel(0, 240);
  await page.waitForTimeout(150);
  const afterWheelX = await tabs.evaluate(el => el.scrollLeft);
  assert.ok(afterWheelX > initialX, 'Mouse wheel must scroll the compact tabs without a trackpad');

  await tabs.getByRole('tab', { name: 'Overlay FX' }).click();
  const effects = page.getByRole('region', { name: 'Overlay effects' });
  await effects.waitFor({ state: 'visible' });
  assert.equal(await effects.getByRole('button', { name: 'Film Grain' }).count(), 1,
    'Overlay selection must show the choices directly, without a redundant expand step');
  await effects.getByRole('button', { name: 'Film Grain' }).click();
  const chosen = await page.evaluate(async () => {
    const modulePath = '/src/store/useOverlayEffectsStore.ts';
    const { useOverlayEffectsStore } = await import(/* @vite-ignore */ modulePath);
    return useOverlayEffectsStore.getState().lyrics.effect;
  });
  assert.equal(chosen, 'film-grain', 'Overlay selection must update the existing store');
  assert.equal(await page.getByRole('tab', { name: 'Overlay FX' }).getAttribute('aria-selected'), 'true');

  await page.getByRole('button', { name: 'Quick Design', exact: true }).click();
  const backgrounds = page.locator('[aria-label="Background presets, scroll horizontally"]:visible');
  const bounds = await backgrounds.evaluate(el => ({
    scrollWidth: el.scrollWidth,
    clientWidth: el.clientWidth,
    scrollHeight: el.scrollHeight,
    clientHeight: el.clientHeight,
    scrollbarWidth: getComputedStyle(el).scrollbarWidth
  }));
  assert.ok(bounds.scrollWidth > bounds.clientWidth, 'Backdrop carousel must remain horizontally browsable');
  assert.equal(bounds.scrollbarWidth, 'thin', 'Backdrop carousel should have a subtle scrollbar');
  assert.equal(await page.getByRole('button', { name: 'Scroll backgrounds right' }).count(), 0,
    'Background gallery must not add another button toolbar');
  // Exercise the shared renderer with two deterministic decoded frames, then
  // simulate a decoder losing its frame while seeking at a loop boundary.
  const backgroundPixels = await page.evaluate(async () => {
    const path = '/src/lib/lyricsBackgrounds.ts';
    const { drawBackgroundCanvas } = await import(/* @vite-ignore */ path);
    const canvas = document.createElement('canvas');
    canvas.width = 96; canvas.height = 96;
    const ctx = canvas.getContext('2d')!;
    const makeFrame = (color: string) => {
      const source = document.createElement('canvas');
      source.width = 96; source.height = 96;
      const context = source.getContext('2d')!;
      context.fillStyle = color; context.fillRect(0, 0, 96, 96);
      return new VideoFrame(source, { timestamp: 0 });
    };
    const outgoing = makeFrame('#ff0000');
    const incoming = makeFrame('#0000ff');
    const unavailable = document.createElement('video');
    const pixels = () => Array.from(ctx.getImageData(0, 0, 96, 96).data);
    try {
      const base = { type: 'video' as const, value: 'test-loop', videoElement: outgoing,
        videoCrossfadeElement: incoming, videoCrossfadeAlpha: 0.5 };
      drawBackgroundCanvas(ctx, 96, 96, 1, base);
      const mixed = Array.from(ctx.getImageData(48, 48, 1, 1).data);
      const styled = { ...base, blur: 18, dim: 0.25, vignette: 0.6, brightness: 0.9, saturation: 0.75 };
      drawBackgroundCanvas(ctx, 96, 96, 1, styled);
      const before = pixels();
      drawBackgroundCanvas(ctx, 96, 96, 1.01, { ...styled, videoCrossfadeElement: unavailable });
      const incomingStall = pixels();
      drawBackgroundCanvas(ctx, 96, 96, 1.02, { ...styled, videoElement: unavailable, videoCrossfadeAlpha: 0 });
      const primaryStall = pixels();
      return { mixed, incomingStable: before.every((v, i) => v === incomingStall[i]),
        primaryStable: before.every((v, i) => v === primaryStall[i]) };
    } finally {
      outgoing.close(); incoming.close();
    }
  });
  assert.ok(Math.abs(backgroundPixels.mixed[0] - 128) <= 2 && Math.abs(backgroundPixels.mixed[2] - 128) <= 2,
    'Loop overlap must blend both decoded images');
  assert.ok(backgroundPixels.incomingStable, 'Incoming decoder stall must retain blur, dim and vignette');
  assert.ok(backgroundPixels.primaryStable, 'Primary decoder stall must retain the last styled background');
  console.log('Compact Lyrics Studio tabs, mouse-wheel navigation, overlay controls, subtle background scrolling, and loop compositing passed');
} finally {
  await browser?.close();
  server.kill('SIGTERM');
}
