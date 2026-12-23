#!/usr/bin/env node
/**
 * Render a Joelizer project file (.joelizer) to MP4 outside the browser tab.
 *
 *   node colab/render.mjs "My song.joelizer" -o out.mp4
 *
 * Runs on your own computer, or on a free notebook (Colab, Kaggle) through
 * colab/Joelizer_Render.ipynb. It drives headless Chrome with the same
 * compositor as the in-app exporter, so the picture matches the editor.
 *
 * Encoders:
 *   auto    Default. Chrome decodes, draws and encodes H.264/AAC. If the machine
 *           has an NVIDIA GPU, three seconds of the project are first rendered
 *           each way and the fastest way is used for the whole video.
 *   chrome  Always Chrome, no GPU, no speed test.
 *   x264    Raw frames go to ffmpeg/libx264 (slower; for comparison).
 *   nvenc   Raw frames go to an NVIDIA GPU (h264_nvenc).
 *
 * Why the GPU has to prove itself: at 1080p30 with transitions, on 2 CPU cores,
 * decoding took about 16 ms a frame, drawing 20 ms and encoding only 6 ms. A
 * GPU encoder can only save part of those 6 ms.
 *
 * --workers N renders N parts of the timeline at once and joins them. It helps
 * on machines with 4 or more CPU cores and enough memory (each worker loads
 * the project's media). Audio-reactive visualizer scenes can differ very
 * slightly for the first moments of each part; use 1 worker for an exact match.
 */
import { createServer } from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { createReadStream, createWriteStream, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir, cpus } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args.splice(i, 2)[1] : fallback; };
const has = name => { const i = args.indexOf(`--${name}`); if (i >= 0) args.splice(i, 1); return i >= 0; };
const outIndex = args.indexOf('-o');
let output = outIndex >= 0 ? args.splice(outIndex, 2)[1] : null;
let encoder = flag('encoder', 'auto');
const workersFlag = flag('workers', null);
const tryFlag = flag('try', null);
const chromePath = flag('chrome', process.env.CHROME_PATH || null);
const dist = path.resolve(flag('dist', path.join(root, 'dist-render')));
const keep = has('keep-temp');
const benchmark = has('benchmark');
const bundlePath = args[0];
const fail = message => { console.error(`\nError: ${message}`); process.exit(1); };
if (!bundlePath || has('help')) {
  console.log('Usage: node colab/render.mjs <project.joelizer> [-o out.mp4] [--encoder auto|chrome|x264|nvenc] [--workers N] [--benchmark]');
  process.exit(bundlePath ? 0 : 1);
}
if (!existsSync(bundlePath)) fail(`Project file not found: ${bundlePath}`);
if (!existsSync(path.join(dist, 'render.html'))) fail('The render harness is not built. Run "npm ci" and "npm run build:render" in the Joelizer folder first.');
for (const tool of ['ffmpeg', 'ffprobe']) if (spawnSync(tool, ['-version']).status !== 0) fail(`${tool} is not installed.`);

// ---- 1. Unpack and verify the project file ---------------------------------
const work = mkdtempSync(path.join(tmpdir(), 'joelizer-render-'));
const cleanup = () => { if (!keep) try { rmSync(work, { recursive: true, force: true }); } catch {} };
process.on('exit', cleanup);
process.on('SIGINT', () => process.exit(130));
const bundleDir = path.join(work, 'bundle');
if (spawnSync('unzip', ['-q', '-o', path.resolve(bundlePath), '-d', bundleDir]).status !== 0) {
  // No unzip tool: fall back to the app's own ZIP library.
  const { default: JSZip } = await import('jszip');
  const { mkdirSync } = await import('node:fs');
  const zip = await JSZip.loadAsync(readFileSync(bundlePath));
  for (const [name, entry] of Object.entries(zip.files)) {
    if (entry.dir || name.includes('..') || path.isAbsolute(name)) continue;
    const target = path.join(bundleDir, name);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, await entry.async('nodebuffer'));
  }
}
const readJson = name => JSON.parse(readFileSync(path.join(bundleDir, name), 'utf8'));
let manifest, project, stores;
try { manifest = readJson('manifest.json'); project = readJson('project.json'); stores = readJson('stores.json'); }
catch { fail('This is not a Joelizer project file (manifest.json, project.json or stores.json is missing).'); }
if (manifest.format !== 'joelizer-bundle' || manifest.version !== 1) fail(`Unsupported project file version (${manifest.format} v${manifest.version}). Update Joelizer and this script together.`);
for (const file of manifest.files) {
  if (!/^media\/[a-f0-9]{16,64}\.[a-z0-9]{2,5}$/.test(file.path)) fail(`Unexpected file in project: ${file.path}`);
  const onDisk = path.join(bundleDir, file.path);
  if (!existsSync(onDisk) || statSync(onDisk).size !== file.size) fail(`Media file is missing or incomplete: ${file.path}. Save the project file again.`);
  const hash = createHash('sha256');
  await new Promise((resolve, reject) => createReadStream(onDisk).on('data', d => hash.update(d)).on('end', resolve).on('error', reject));
  if (hash.digest('hex') !== file.sha256) fail(`Media file is damaged: ${file.path}. Save the project file again.`);
}
const { width, height, fps } = project;
const totalFrames = Math.max(1, Math.ceil(project.exportRange.duration * fps));
output = path.resolve(output || `${path.basename(bundlePath).replace(/\.joelizer$/i, '')}.mp4`);
console.log(`Project: ${manifest.projectName} · ${width}×${height} @ ${fps} fps · ${project.exportRange.duration.toFixed(1)} s · ${totalFrames} frames · ${manifest.files.length} media files`);

// ---- 2. Pick the encoder -----------------------------------------------------
function nvencWorks() {
  const test = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=256x256:d=0.2',
    '-c:v', 'h264_nvenc', '-f', 'null', '-'], { timeout: 20000 });
  return test.status === 0;
}
if (encoder === 'nvenc' && !nvencWorks()) fail('This machine has no working NVIDIA encoder (h264_nvenc). In Colab choose Runtime > Change runtime type > T4 GPU, or use --encoder x264.');
if (!['auto', 'chrome', 'x264', 'nvenc'].includes(encoder)) fail(`Unknown encoder "${encoder}".`);
const cores = cpus().length;
const workers = Math.max(1, Math.min(8, Math.floor(totalFrames / (fps * 2)) || 1, Number(workersFlag) || 1));
const crf = project.exportQuality === 'maximum' ? 14 : project.exportQuality === 'balanced' ? 20 : 16;
const colour = ['-vf', 'scale=out_color_matrix=bt709:out_range=tv', '-pix_fmt', 'yuv420p', '-colorspace', 'bt709',
  '-color_primaries', 'bt709', '-color_trc', 'bt709'];
const videoArgsFor = codec => codec === 'nvenc'
  ? ['-c:v', 'h264_nvenc', '-preset', 'p5', '-tune', 'hq', '-rc', 'vbr', '-cq', String(crf + 3), '-b:v', '0', '-g', String(fps * 2)]
  : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(crf), '-g', String(fps * 2)];
const gpuName = () => {
  const smi = spawnSync('nvidia-smi', ['--query-gpu=name', '--format=csv,noheader'], { timeout: 15000 });
  return smi.status === 0 ? smi.stdout.toString().trim().split('\n')[0] : '';
};
console.log(`Machine: ${gpuName() || 'no NVIDIA GPU'} · ${workers} render worker${workers > 1 ? 's' : ''} · ${cores} CPU cores`);

// ---- 3. Local server: harness, media, and frame intake ----------------------
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.mp4': 'video/mp4', '.mov': 'video/quicktime',
  '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.woff2': 'font/woff2', '.wasm': 'application/wasm' };
const encoders = [];
const progress = new Map();
const audioPath = path.join(work, 'audio.wav');
const chromeOut = index => path.join(work, `chrome-${String(index).padStart(2, '0')}.mp4`);
let hasAudio = false;
function serveFile(req, res, file) {
  if (!existsSync(file) || !statSync(file).isFile()) { res.writeHead(404).end(); return; }
  const size = statSync(file).size;
  const headers = { 'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (range && size > 0) {
    const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(size - 1, Number(range[2])) : size - 1;
    if (start > end || start >= size) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }).end(); return; }
    res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
    createReadStream(file, { start, end }).pipe(res);
  } else {
    res.writeHead(200, { ...headers, 'Content-Length': size });
    createReadStream(file).pipe(res);
  }
}
const inside = (base, relative) => { const full = path.resolve(base, relative); return full.startsWith(base + path.sep) ? full : null; };
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const done = (code = 200) => res.writeHead(code).end();
  if (req.method === 'POST') {
    if (url.pathname === '/__frames') {
      const stdin = encoders[Number(url.searchParams.get('worker')) || 0]?.stdin;
      if (!stdin || stdin.destroyed) { req.resume(); return done(500); }
      req.pipe(stdin, { end: false });
      req.on('end', () => done()); req.on('error', () => done(500));
    } else if (url.pathname === '/__audio') {
      req.pipe(createWriteStream(audioPath)).on('finish', () => { hasAudio = true; done(); });
    } else if (url.pathname === '/__output') {
      req.pipe(createWriteStream(chromeOut(Number(url.searchParams.get('worker')) || 0), { flags: 'a' })).on('finish', () => done());
    } else if (url.pathname === '/__progress') {
      let body = ''; req.on('data', d => { body += d; }); req.on('end', () => { try { const p = JSON.parse(body); progress.set(p.worker, p); } catch {} done(); });
    } else done(404);
    return;
  }
  if (url.pathname.startsWith('/__bundle/')) {
    const file = inside(bundleDir, decodeURIComponent(url.pathname.slice('/__bundle/'.length)));
    return file ? serveFile(req, res, file) : done(403);
  }
  const file = inside(dist, '.' + decodeURIComponent(url.pathname === '/' ? '/render.html' : url.pathname));
  return file ? serveFile(req, res, file) : done(403);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

// ---- 4. Render ---------------------------------------------------------------
const { createRequire } = await import('node:module');
let chromium;
try { ({ chromium } = createRequire(path.join(root, 'package.json'))('playwright')); }
catch { try { ({ chromium } = createRequire(path.join(root, 'package.json'))('playwright-core')); } catch { fail('Playwright is not installed. Run "npm ci" in the Joelizer folder.'); } }
const baseArgs = ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--ignore-gpu-blocklist', '--disable-dev-shm-usage'];
const gpuArgs = ['--use-angle=vulkan', '--enable-features=Vulkan', '--disable-vulkan-surface', '--enable-gpu-rasterization'];
const launchChrome = gpu => {
  const options = { headless: true, args: gpu ? [...baseArgs, ...gpuArgs] : baseArgs };
  return chromium.launch(chromePath ? { ...options, executablePath: chromePath } : { ...options, channel: 'chrome' });
};
let browser;
try { browser = await launchChrome(false); }
catch (error) { fail(`Could not start Google Chrome (${String(error.message).split('\n')[0]}). Install Google Chrome, or pass --chrome /path/to/chrome. Chromium without H.264 support cannot decode most clips.`); }

let started = Date.now();
let testing = false;
const ticker = setInterval(() => {
  const doneFrames = [...progress.values()].reduce((sum, p) => sum + (p.frame || 0), 0);
  const seconds = (Date.now() - started) / 1000;
  if (doneFrames && !testing) process.stdout.write(`\r  ${Math.min(doneFrames, totalFrames)} / ${totalFrames} frames · ${(doneFrames / seconds).toFixed(1)} fps · ${seconds.toFixed(0)} s   `);
}, 1000);
const openPage = async () => {
  const page = await browser.newPage();
  page.on('pageerror', error => console.error('\n[page]', String(error).slice(0, 300)));
  await page.goto(`${origin}/render.html`, { waitUntil: 'load' });
  await page.waitForFunction(() => typeof window.joelizerRender === 'function', null, { timeout: 60000 });
  return page;
};
const runPage = async options => {
  const page = await openPage();
  try { return await page.evaluate(([p, s, o]) => window.joelizerRender(p, s, o), [structuredClone(project), stores, options]); }
  finally { await page.close().catch(() => {}); }
};
const ffmpegDone = child => new Promise((resolve, reject) => {
  let log = '';
  child.stderr?.on('data', d => { log = (log + d).slice(-2000); });
  child.on('error', reject);
  child.on('close', code => code === 0 ? resolve() : reject(new Error(`ffmpeg failed (${code}): ${log.trim().split('\n').slice(-3).join(' | ')}`)));
});
const joinParts = async parts => {
  const list = path.join(work, 'parts.txt');
  writeFileSync(list, parts.map(part => `file '${part.replace(/'/g, "'\\''")}'`).join('\n'));
  const mux = ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list];
  if (hasAudio) mux.push('-i', audioPath, '-map', '0:v:0', '-map', '1:a:0', '-c:a', 'aac', '-b:a', '320k', '-ar', '48000', '-t', String(totalFrames / fps));
  else mux.push('-map', '0:v:0');
  mux.push('-c:v', 'copy', '-movflags', '+faststart', output);
  await ffmpegDone(spawn('ffmpeg', mux));
};
/** Frames drawn in Chrome, encoded by ffmpeg. */
const rawPart = async (codec, from, to, index, file, sendAudio) => {
  const child = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${width}x${height}`,
    '-framerate', String(fps), '-i', 'pipe:0', '-an', ...colour, ...videoArgsFor(codec), file], { stdio: ['pipe', 'ignore', 'pipe'] });
  child.stdin.on('error', () => {});
  encoders[index] = child;
  const finished = ffmpegDone(child);
  finished.catch(() => {});
  try { await runPage({ mode: 'frames', from, to, warmup: Math.min(from, fps), sendAudio, worker: index }); }
  finally { child.stdin.end(); }
  await finished;
};
const per = Math.ceil(totalFrames / workers);
const renderAll = async codec => {
  progress.clear();
  for (let i = 0; i < workers; i++) rmSync(chromeOut(i), { force: true });
  if (codec === 'chrome' && workers === 1) {
    await runPage({ mode: 'webcodecs' });
    await ffmpegDone(spawn('ffmpeg', ['-y', '-loglevel', 'error', '-i', chromeOut(0), '-c', 'copy', '-movflags', '+faststart', output]));
  } else if (codec === 'chrome') {
    // Parts are rendered side by side; the soundtrack is mixed once for the whole length.
    await Promise.all([
      project.audio?.url || project.videoClips.some(c => c.audioMuted === false) ? runPage({ mode: 'audio' }) : null,
      ...Array.from({ length: workers }, (_, i) =>
        runPage({ mode: 'webcodecs', from: i * per, to: Math.min(totalFrames, (i + 1) * per), worker: i }))
    ]);
    await joinParts(Array.from({ length: workers }, (_, i) => chromeOut(i)));
  } else {
    const parts = Array.from({ length: workers }, (_, i) => path.join(work, `part-${String(i).padStart(2, '0')}.mp4`));
    await Promise.all(parts.map((file, i) => rawPart(codec, i * per, Math.min(totalFrames, (i + 1) * per), i, file, i === 0)));
    await joinParts(parts);
  }
};
/** The graphics chip Chrome draws with, or '' when it is drawing in software. */
const chromeGpu = async () => {
  const page = await browser.newPage();
  try {
    const name = await page.evaluate(() => {
      const gl = document.createElement('canvas').getContext('webgl');
      const info = gl?.getExtension('WEBGL_debug_renderer_info');
      return info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : '';
    });
    return /swiftshader|llvmpipe|software/i.test(name) ? '' : name;
  } finally { await page.close(); }
};
/** Render the same three seconds each way and keep the fastest. */
async function pickFastest() {
  const plain = { label: 'CPU only', codec: 'chrome', gpu: false };
  // --try chrome,x264 runs the comparison without a GPU (used by the tests).
  const forced = tryFlag ? tryFlag.split(',').map(codec => ({ label: codec, codec, gpu: false })) : null;
  if (!forced && (!gpuName() || totalFrames < fps * 20)) return plain;
  const ways = forced || [plain, { label: 'GPU drawing', codec: 'chrome', gpu: true },
    ...(nvencWorks() ? [{ label: 'GPU encoding', codec: 'nvenc', gpu: false }] : [])];
  const length = Math.min(totalFrames, fps * 3), from = Math.floor((totalFrames - length) / 2), index = 90;
  let best = null, onGpu = false;
  testing = true;
  console.log('Speed test: the same 3 seconds of your project, each way');
  for (const way of ways) {
    try {
      if (way.gpu !== onGpu) { await browser.close(); browser = await launchChrome(way.gpu); onGpu = way.gpu; }
      if (way.gpu && !await chromeGpu()) throw new Error('Chrome cannot use this GPU');
      const begin = Date.now();
      if (way.codec === 'chrome') await runPage({ mode: 'webcodecs', from, to: from + length, worker: index });
      else await rawPart(way.codec, from, from + length, index, path.join(work, 'test.mp4'), false);
      const speed = length / ((Date.now() - begin) / 1000);
      console.log(`  ${way.label}: ${speed.toFixed(1)} frames per second`);
      if (!best || speed > best.speed) best = { ...way, speed };
    } catch (error) { console.log(`  ${way.label}: not available (${String(error.message).split('\n')[0].slice(0, 120)})`); }
  }
  testing = false;
  best ||= plain;
  if (best.gpu !== onGpu) { await browser.close(); browser = await launchChrome(best.gpu); }
  console.log(`Using: ${best.label}`);
  return best;
}
let used;
try {
  used = encoder === 'auto' ? await pickFastest() : { label: encoder, codec: encoder, gpu: false };
  started = Date.now();
  try { await renderAll(used.codec); }
  catch (error) {
    if (encoder !== 'auto' || (used.codec === 'chrome' && !used.gpu)) throw error;
    console.log(`\n${used.label} stopped (${String(error.message).split('\n')[0].slice(0, 160)}). Starting again on the CPU.`);
    await browser.close().catch(() => {});
    browser = await launchChrome(false); hasAudio = false;
    used = { label: 'CPU only', codec: 'chrome', gpu: false };
    started = Date.now();
    await renderAll('chrome');
  }
} catch (error) {
  clearInterval(ticker);
  await browser.close().catch(() => {}); server.close();
  fail(String(error.message || error).split('\n')[0]);
}
clearInterval(ticker);
await browser.close().catch(() => {});
server.close();

// ---- 5. Verify what was written ----------------------------------------------
const probe = JSON.parse(spawnSync('ffprobe', ['-v', 'error', '-count_frames', '-show_entries',
  'stream=codec_type,codec_name,width,height,nb_read_frames,duration', '-show_entries', 'format=duration,size', '-of', 'json', output]).stdout.toString() || '{}');
const video = probe.streams?.find(s => s.codec_type === 'video');
const audio = probe.streams?.find(s => s.codec_type === 'audio');
if (!video) fail('The output has no video stream.');
const frames = Number(video.nb_read_frames);
if (Math.abs(frames - totalFrames) > 2) fail(`Expected ${totalFrames} frames but the file has ${frames}.`);
if (video.width !== width || video.height !== height) fail(`Expected ${width}×${height} but the file is ${video.width}×${video.height}.`);
if (project.audio?.url && !audio) fail('The soundtrack is missing from the output.');
const seconds = (Date.now() - started) / 1000;
console.log(`\nDone: ${output}`);
console.log(`  ${frames} frames, ${video.width}×${video.height}, ${audio ? audio.codec_name + ' audio' : 'no audio'}, ${(Number(probe.format.size) / 1e6).toFixed(1)} MB`);
console.log(`  Rendered in ${seconds.toFixed(1)} s (${(frames / seconds).toFixed(1)} fps, ${(project.exportRange.duration / seconds).toFixed(2)}× real time)`);
if (benchmark) console.log(JSON.stringify({ encoder: used.codec, gpu: used.gpu || used.codec === 'nvenc', workers, seconds: +seconds.toFixed(1), fps: +(frames / seconds).toFixed(1) }));
process.exit(0);
