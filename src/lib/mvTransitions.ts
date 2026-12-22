/**
 * Scene transitions for MV Studio. The outgoing clip is already on the canvas;
 * `drawIncoming` paints the incoming clip full-frame. Everything is a pure
 * function of progress and timeline time, so preview and export match.
 */
export type MVTransitionType = 'cut' | 'crossfade' | 'dissolve' | 'fade' | 'morph' | 'slide' | 'slide-left' |
  'slide-up' | 'slide-down' | 'push' | 'wipe' | 'zoom' | 'blur' | 'flash' | 'spin' | 'glitch';
export const MV_TRANSITIONS: { id: MVTransitionType; label: string }[] = [
  { id: 'cut', label: 'Cut' }, { id: 'crossfade', label: 'Crossfade' }, { id: 'dissolve', label: 'Dissolve' },
  { id: 'fade', label: 'Fade through black' }, { id: 'flash', label: 'Flash' }, { id: 'morph', label: 'Morph' },
  { id: 'blur', label: 'Blur' }, { id: 'zoom', label: 'Zoom' }, { id: 'spin', label: 'Spin' },
  { id: 'slide', label: 'Slide from right' }, { id: 'slide-left', label: 'Slide from left' },
  { id: 'slide-up', label: 'Slide from below' }, { id: 'slide-down', label: 'Slide from above' },
  { id: 'push', label: 'Push' }, { id: 'wipe', label: 'Wipe' }, { id: 'glitch', label: 'Glitch' }
];
const smooth = (t: number) => t * t * (3 - 2 * t);
/** Deterministic 0..1 hash; never Math.random, so re-renders are identical. */
function hash(a: number, b: number): number {
  let h = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

export function drawMVTransition(
  ctx: CanvasRenderingContext2D, W: number, H: number, type: MVTransitionType | string,
  rawProgress: number, time: number, drawIncoming: () => void
): void {
  const p = Math.max(0, Math.min(1, rawProgress));
  const e = smooth(p);
  const side = Math.min(W, H);
  const scaleAbout = (s: number) => { ctx.translate(W / 2, H / 2); ctx.scale(s, s); ctx.translate(-W / 2, -H / 2); };
  ctx.save();
  switch (type) {
    case 'cut': break;
    case 'fade': {
      // Dip to black: outgoing fades out in the first half, incoming fades up in the second.
      if (p < 0.5) { ctx.fillStyle = `rgba(0,0,0,${smooth(p * 2)})`; ctx.fillRect(0, 0, W, H); }
      else {
        drawIncoming();
        ctx.fillStyle = `rgba(0,0,0,${1 - smooth((p - 0.5) * 2)})`; ctx.fillRect(0, 0, W, H);
      }
      break;
    }
    case 'flash': {
      if (p >= 0.5) drawIncoming();
      ctx.fillStyle = `rgba(255,255,255,${Math.sin(p * Math.PI) ** 1.5})`; ctx.fillRect(0, 0, W, H);
      break;
    }
    case 'dissolve': {
      // Softer than a straight mix: the incoming picture resolves out of a slight blur.
      ctx.globalAlpha = e;
      ctx.filter = `blur(${((1 - e) * side * 0.012).toFixed(2)}px)`;
      drawIncoming();
      break;
    }
    case 'morph': {
      ctx.globalAlpha = e;
      ctx.filter = `blur(${(Math.sin(p * Math.PI) * side * 0.004).toFixed(2)}px)`;
      scaleAbout(1.2 - 0.2 * e);
      drawIncoming();
      break;
    }
    case 'blur': {
      // Blur the outgoing picture in place, then bring the incoming one into focus.
      const amount = Math.sin(p * Math.PI) * side * 0.03;
      ctx.save(); ctx.filter = `blur(${amount.toFixed(2)}px)`; ctx.drawImage(ctx.canvas, 0, 0, W, H); ctx.restore();
      ctx.globalAlpha = e; ctx.filter = `blur(${amount.toFixed(2)}px)`;
      drawIncoming();
      break;
    }
    case 'zoom': { ctx.globalAlpha = e; scaleAbout(1.2 - 0.2 * e); drawIncoming(); break; }
    case 'spin': {
      ctx.globalAlpha = e;
      ctx.translate(W / 2, H / 2); ctx.rotate((1 - e) * -Math.PI / 2); ctx.scale(1.6 - 0.6 * e, 1.6 - 0.6 * e);
      ctx.translate(-W / 2, -H / 2);
      drawIncoming();
      break;
    }
    case 'slide': { ctx.translate(W * (1 - e), 0); drawIncoming(); break; }
    case 'slide-left': { ctx.translate(-W * (1 - e), 0); drawIncoming(); break; }
    case 'slide-up': { ctx.translate(0, H * (1 - e)); drawIncoming(); break; }
    case 'slide-down': { ctx.translate(0, -H * (1 - e)); drawIncoming(); break; }
    case 'push': {
      // Move what is already drawn to the left, and bring the new picture in beside it.
      ctx.drawImage(ctx.canvas, -W * e, 0, W, H);
      ctx.translate(W * (1 - e), 0);
      drawIncoming();
      break;
    }
    case 'wipe': {
      ctx.beginPath(); ctx.rect(0, 0, W * e, H); ctx.clip();
      drawIncoming();
      break;
    }
    case 'glitch': {
      // Horizontal slices of the incoming picture jump sideways, settling as the cut lands.
      const frame = Math.floor(time * 24);
      const slices = 10;
      const strength = Math.sin(p * Math.PI);
      for (let i = 0; i < slices; i++) {
        const visible = hash(frame, i) < 0.15 + e * 0.95;
        if (!visible) continue;
        const y = Math.floor(i * H / slices), h = Math.ceil(H / slices);
        const shift = (hash(frame + 7, i) - 0.5) * W * 0.16 * strength;
        ctx.save();
        ctx.beginPath(); ctx.rect(0, y, W, h); ctx.clip();
        ctx.translate(shift, 0);
        drawIncoming();
        ctx.restore();
      }
      // Colour fringe bars.
      ctx.globalCompositeOperation = 'screen';
      for (let i = 0; i < 4; i++) {
        const y = hash(frame + 13, i) * H, h = (0.01 + hash(frame + 17, i) * 0.03) * H;
        ctx.fillStyle = i % 2 ? `rgba(255,0,80,${0.35 * strength})` : `rgba(0,220,255,${0.35 * strength})`;
        ctx.fillRect(0, y, W, h);
      }
      break;
    }
    default: { ctx.globalAlpha = e; drawIncoming(); }
  }
  ctx.restore();
}
