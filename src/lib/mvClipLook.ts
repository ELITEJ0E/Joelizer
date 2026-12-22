/**
 * Per-clip look (colour, filter preset, opacity, rotation, flip) and in/out
 * animation. One drawing function is used by the live preview and by the
 * frame-accurate exporter, so what you see is what is exported.
 */
import { drawFramedMedia, type MediaFrameSettings } from './lyricsBackgrounds';
import { getMVClipMotion, applyMVClipMotion, type MVClipMotion } from './mvClipMotion';
import { animationState, type MVAnimation } from './mvAnimation';

export type MVFilterPreset = 'none' | 'vivid' | 'warm' | 'cool' | 'vintage' | 'mono' | 'noir' | 'faded' | 'dream';
export const MV_FILTER_PRESETS: { id: MVFilterPreset; label: string }[] = [
  { id: 'none', label: 'Original' }, { id: 'vivid', label: 'Vivid' }, { id: 'warm', label: 'Warm' },
  { id: 'cool', label: 'Cool' }, { id: 'vintage', label: 'Vintage' }, { id: 'mono', label: 'Mono' },
  { id: 'noir', label: 'Noir' }, { id: 'faded', label: 'Faded' }, { id: 'dream', label: 'Dream' }
];
export interface MVClipLook {
  /** 1 = unchanged. Range 0..2. */
  brightness?: number; contrast?: number; saturation?: number;
  /** Blur as a fraction of the shorter canvas side (0..0.03). */
  blur?: number;
  filterPreset?: MVFilterPreset;
  /** 0..1 */
  filterStrength?: number;
  opacity?: number;
  /** Degrees. */
  rotation?: number;
  flipX?: boolean; flipY?: boolean;
  animIn?: MVAnimation; animOut?: MVAnimation; animDuration?: number;
}
export const CLIP_LOOK_KEYS = ['brightness', 'contrast', 'saturation', 'blur', 'filterPreset', 'filterStrength',
  'opacity', 'rotation', 'flipX', 'flipY', 'animIn', 'animOut', 'animDuration'] as const;
export function pickClipLook<T extends MVClipLook>(clip: T): MVClipLook {
  const look: Record<string, unknown> = {};
  for (const key of CLIP_LOOK_KEYS) if (clip[key] !== undefined) look[key] = clip[key];
  return look as MVClipLook;
}

type Tone = { b: number; c: number; s: number; sepia: number; gray: number; hue: number; blur: number };
const NEUTRAL: Tone = { b: 1, c: 1, s: 1, sepia: 0, gray: 0, hue: 0, blur: 0 };
const PRESETS: Record<MVFilterPreset, Partial<Tone>> = {
  none: {},
  vivid: { s: 1.5, c: 1.12 },
  warm: { sepia: 0.28, s: 1.15, b: 1.03 },
  cool: { hue: -14, s: 0.95, b: 1.02, c: 1.04 },
  vintage: { sepia: 0.5, c: 0.9, b: 1.06, s: 0.85 },
  mono: { gray: 1 },
  noir: { gray: 1, c: 1.4, b: 0.92 },
  faded: { c: 0.82, b: 1.1, s: 0.8 },
  dream: { b: 1.1, s: 1.2, c: 0.92, blur: 0.0025 }
};
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Number.isFinite(v) ? v : lo));

/** CSS/canvas filter string for a clip, or '' when the clip is unchanged. */
export function clipFilterString(look: MVClipLook, minSide: number): string {
  const preset = PRESETS[look.filterPreset ?? 'none'] ?? {};
  const k = clamp(look.filterStrength ?? 1, 0, 1);
  const mix = (key: keyof Tone) => NEUTRAL[key] + ((preset[key] ?? NEUTRAL[key]) - NEUTRAL[key]) * k;
  const b = mix('b') * clamp(look.brightness ?? 1, 0, 2);
  const c = mix('c') * clamp(look.contrast ?? 1, 0, 2);
  const s = mix('s') * clamp(look.saturation ?? 1, 0, 2);
  const blurPx = (mix('blur') + clamp(look.blur ?? 0, 0, 0.03)) * minSide;
  const parts: string[] = [];
  if (Math.abs(b - 1) > 0.004) parts.push(`brightness(${b.toFixed(3)})`);
  if (Math.abs(c - 1) > 0.004) parts.push(`contrast(${c.toFixed(3)})`);
  if (Math.abs(s - 1) > 0.004) parts.push(`saturate(${s.toFixed(3)})`);
  if (mix('sepia') > 0.004) parts.push(`sepia(${mix('sepia').toFixed(3)})`);
  if (mix('gray') > 0.004) parts.push(`grayscale(${mix('gray').toFixed(3)})`);
  if (Math.abs(mix('hue')) > 0.1) parts.push(`hue-rotate(${mix('hue').toFixed(1)}deg)`);
  if (blurPx > 0.2) parts.push(`blur(${blurPx.toFixed(2)}px)`);
  return parts.join(' ');
}

export type DrawableClip = MediaFrameSettings & MVClipLook & {
  startTime: number; endTime: number; effect?: MVClipMotion;
};

/**
 * Draw one main-track clip frame: motion (pan/zoom), in/out animation,
 * rotation, flip, opacity, colour and framing. `time` is timeline seconds.
 * Any filter already set on the context (e.g. by a transition) is kept.
 */
export function drawMVClip(
  ctx: CanvasRenderingContext2D, W: number, H: number, clip: DrawableClip,
  source: CanvasImageSource, sourceW: number, sourceH: number, time: number
): void {
  const duration = Math.max(0.01, clip.endTime - clip.startTime);
  const local = Math.max(0, Math.min(duration, time - clip.startTime));
  const anim = animationState(clip.animIn, clip.animOut, clip.animDuration, local, duration);
  const alpha = clamp(clip.opacity ?? 1, 0, 1) * anim.alpha;
  if (alpha <= 0.001) return;
  ctx.save();
  ctx.globalAlpha *= alpha;
  applyMVClipMotion(ctx, getMVClipMotion(clip.effect, local / duration, W, H), W, H);
  const rotation = (clip.rotation ?? 0) + anim.rotation;
  if (anim.dx || anim.dy || anim.scale !== 1 || rotation || clip.flipX || clip.flipY) {
    ctx.translate(W / 2 + anim.dx * W, H / 2 + anim.dy * H);
    if (rotation) ctx.rotate(rotation * Math.PI / 180);
    ctx.scale(anim.scale * (clip.flipX ? -1 : 1), anim.scale * (clip.flipY ? -1 : 1));
    ctx.translate(-W / 2, -H / 2);
  }
  const filter = clipFilterString(clip, Math.min(W, H));
  if (filter) ctx.filter = ctx.filter && ctx.filter !== 'none' ? `${ctx.filter} ${filter}` : filter;
  drawFramedMedia(ctx, source, W, H, sourceW, sourceH, clip);
  ctx.restore();
}
