/**
 * Regression: clips cut from the SAME source file, joined by transitions and
 * layered with a picture-in-picture overlay, must each keep one decoder for
 * their whole life. Before this was fixed, every transition frame restarted
 * the decoder and exports took several times longer.
 *
 * Needs public/staged/smoke-video.mp4 (see .github/workflows/verify-video-export.yml).
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright';

if (!existsSync('public/staged/smoke-video.mp4')) {
  console.log('SKIP decoder regression test: public/staged/smoke-video.mp4 is missing.');
  process.exit(0);
}
const port = 4179;
const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(port)],
  { env: process.env, stdio: 'ignore' });
let browser;
try {
  let ready = false;
  for (let i = 0; i < 60 && !ready; i++) {
    try { ready = (await fetch(`http://127.0.0.1:${port}/`)).ok; } catch {}
    if (!ready) await sleep(500);
  }
  assert.ok(ready, 'Vite failed to start');
  browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
  // A string keeps the bundler from rewriting the function body.
  const result: any = await page.evaluate(`(async () => {
    const { OfflineFrameCompositor } = await import('/src/lib/renderers/OfflineFrameCompositor.ts');
    const { buildCanonicalProjectJson } = await import('/src/lib/projectJsonBuilder.ts');
    const { MV_TRANSITIONS } = await import('/src/lib/mvTransitions.ts');
    const project = await buildCanonicalProjectJson({ resolution: '360p', fps: 30, quality: 'balanced', modeOverride: 'music-video', skipStaging: true });
    const types = MV_TRANSITIONS.map(t => t.id).filter(id => id !== 'cut');
    const clipSeconds = 0.8, count = 5;
    project.exportRange = { start: 0, end: clipSeconds * count, duration: clipSeconds * count };
    project.audio.url = null; project.audio.albumArt = null; project.showLyrics = false; project.lyrics.lines = [];
    project.videoClips = Array.from({ length: count }, (_, i) => ({ id: 'c' + i, assetId: 'x', url: '/staged/smoke-video.mp4', type: 'video',
      startTime: i * clipSeconds, endTime: (i + 1) * clipSeconds, duration: clipSeconds, trimStart: [0.2, 3.1, 1.4, 4.0, 2.2][i], trimEnd: 5,
      speed: 1, audioMuted: true, effect: 'none', transition: types[i % types.length], transitionDuration: 0.3,
      filterPreset: i === 1 ? 'noir' : 'none', animOut: i === count - 1 ? 'fade' : 'none' }));
    project.overlays = [
      { id: 'pip', kind: 'video', url: '/staged/smoke-video.mp4', trimStart: 1, startTime: 0.5, endTime: 3, x: 0.7, y: 0.3, scale: 0.4, rotation: 0, opacity: 1 },
      { id: 'title', kind: 'text', text: 'Title', startTime: 0, endTime: 4, x: 0.5, y: 0.8, scale: 1, rotation: 0, opacity: 1, fontSize: 0.12, color: '#ffffff' }
    ];
    const compositor = new OfflineFrameCompositor(project);
    await compositor.prepare();
    const hashes = new Set();
    let fallbackUsed = false;
    const warn = console.warn; console.warn = (...args) => { if (String(args[0]).includes('browser decoder')) fallbackUsed = true; warn(...args); };
    const total = Math.round(clipSeconds * count * 30);
    for (let i = 0; i < total; i++) {
      const canvas = await compositor.frame(i / 30);
      const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
      let h = 0; for (let k = 0; k < data.length; k += 997) h = (h * 31 + data[k]) | 0;
      hashes.add(h);
    }
    console.warn = warn;
    const opened = compositor.decoderSessionsOpened;
    compositor.dispose();
    return { opened, distinct: hashes.size, total, fallbackUsed };
  })()`);
  assert.equal(result.fallbackUsed, false, 'fast decoder must not fall back');
  // 5 clips + 1 video overlay: exactly one decoder each.
  assert.equal(result.opened, 6, `expected 6 decoder sessions, got ${result.opened}`);
  assert.ok(result.distinct > result.total * 0.9, `footage must keep moving through transitions (${result.distinct}/${result.total} distinct frames)`);
  console.log(`MV export decoder regression passed: ${result.opened} decoders for 5 same-file clips + 1 overlay, ${result.distinct}/${result.total} distinct frames`);
} finally {
  await browser?.close();
  server.kill();
}
