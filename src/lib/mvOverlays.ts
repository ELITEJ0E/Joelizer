/**
 * Overlay track items: titles, pictures and picture-in-picture video drawn
 * above the main track. Shared by the live preview and the exporter.
 */
import { animationState, type MVAnimation } from './mvAnimation';

export type MVBlendMode = 'normal' | 'screen' | 'multiply' | 'overlay' | 'lighten' | 'darken' | 'add';
export const MV_BLEND_MODES: { id: MVBlendMode; label: string }[] = [
  { id: 'normal', label: 'Normal' }, { id: 'screen', label: 'Screen' }, { id: 'add', label: 'Add' },
  { id: 'lighten', label: 'Lighten' }, { id: 'multiply', label: 'Multiply' }, { id: 'darken', label: 'Darken' },
  { id: 'overlay', label: 'Overlay' }
];
export interface MVOverlayItem {
  id: string;
  kind: 'text' | 'image' | 'video';
  assetId?: string;
  /** Resolved media address; filled in when a project is prepared for export. */
  url?: string;
  startTime: number;
  endTime: number;
  /** Source seconds at the start of a video overlay. */
  trimStart?: number;
  /** Centre position as a fraction of the canvas (0..1). */
  x: number; y: number;
  /** 1 = media fits the canvas; text uses fontSize × scale. */
  scale: number;
  rotation: number;
  opacity: number;
  blend?: MVBlendMode;
  animIn?: MVAnimation; animOut?: MVAnimation; animDuration?: number;
  locked?: boolean;
  // Text
  text?: string;
  fontFamily?: string;
  fontWeight?: string;
  /** Fraction of canvas height. */
  fontSize?: number;
  color?: string;
  strokeColor?: string;
  /** Fraction of the font size. */
  strokeWidth?: number;
  background?: string;
  shadow?: boolean;
  align?: 'left' | 'center' | 'right';
}
export type OverlayMedia = { source: CanvasImageSource; width: number; height: number };

export function newOverlayId(): string {
  return `ov-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}
export function defaultTextOverlay(startTime: number, duration = 3): MVOverlayItem {
  return { id: newOverlayId(), kind: 'text', text: 'Your title', startTime, endTime: startTime + duration,
    x: 0.5, y: 0.5, scale: 1, rotation: 0, opacity: 1, fontFamily: 'Montserrat', fontWeight: '800',
    fontSize: 0.09, color: '#ffffff', strokeColor: '#000000', strokeWidth: 0.06, shadow: true,
    align: 'center', animIn: 'fade', animOut: 'fade', animDuration: 0.4 };
}
export function defaultMediaOverlay(kind: 'image' | 'video', assetId: string, startTime: number, duration: number): MVOverlayItem {
  return { id: newOverlayId(), kind, assetId, startTime, endTime: startTime + duration, trimStart: 0,
    x: 0.72, y: 0.28, scale: 0.4, rotation: 0, opacity: 1, animIn: 'fade', animOut: 'fade', animDuration: 0.3 };
}
export function overlaysAt(items: MVOverlayItem[] | undefined, time: number): MVOverlayItem[] {
  return (items || []).filter(item => time >= item.startTime && time < item.endTime);
}
const BLEND: Record<MVBlendMode, GlobalCompositeOperation> = {
  normal: 'source-over', screen: 'screen', multiply: 'multiply', overlay: 'overlay',
  lighten: 'lighten', darken: 'darken', add: 'lighter'
};

function drawText(ctx: CanvasRenderingContext2D, item: MVOverlayItem, H: number): void {
  const size = Math.max(4, (item.fontSize ?? 0.09) * H);
  const lines = (item.text || '').split('\n');
  ctx.font = `${item.fontWeight || '800'} ${size}px "${item.fontFamily || 'Montserrat'}", "Plus Jakarta Sans", sans-serif`;
  ctx.textBaseline = 'middle';
  const align = item.align || 'center';
  ctx.textAlign = align;
  const lineHeight = size * 1.18;
  const widths = lines.map(line => ctx.measureText(line).width);
  const boxW = Math.max(1, ...widths);
  const boxH = lineHeight * lines.length;
  const anchorX = align === 'left' ? -boxW / 2 : align === 'right' ? boxW / 2 : 0;
  if (item.background) {
    const pad = size * 0.28;
    ctx.fillStyle = item.background;
    ctx.beginPath();
    ctx.roundRect(-boxW / 2 - pad, -boxH / 2 - pad * 0.6, boxW + pad * 2, boxH + pad * 1.2, size * 0.18);
    ctx.fill();
  }
  if (item.shadow) { ctx.shadowColor = 'rgba(0,0,0,0.55)'; ctx.shadowBlur = size * 0.18; ctx.shadowOffsetY = size * 0.05; }
  lines.forEach((line, index) => {
    const y = -boxH / 2 + lineHeight * (index + 0.5);
    const stroke = (item.strokeWidth ?? 0) * size;
    if (stroke > 0.3 && item.strokeColor) {
      ctx.lineJoin = 'round'; ctx.lineWidth = stroke; ctx.strokeStyle = item.strokeColor;
      ctx.strokeText(line, anchorX, y);
    }
    ctx.fillStyle = item.color || '#ffffff';
    ctx.fillText(line, anchorX, y);
  });
}

/** Draw every overlay active at `time`, lowest first. Returns how many were drawn. */
export function drawMVOverlays(
  ctx: CanvasRenderingContext2D, W: number, H: number, items: MVOverlayItem[] | undefined,
  time: number, getMedia: (item: MVOverlayItem) => OverlayMedia | null
): number {
  let drawn = 0;
  for (const item of overlaysAt(items, time)) {
    const duration = Math.max(0.01, item.endTime - item.startTime);
    const anim = animationState(item.animIn, item.animOut, item.animDuration, time - item.startTime, duration);
    const alpha = Math.max(0, Math.min(1, item.opacity ?? 1)) * anim.alpha;
    if (alpha <= 0.001) continue;
    const media = item.kind === 'text' ? null : getMedia(item);
    if (item.kind !== 'text' && !media) continue;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.globalCompositeOperation = BLEND[item.blend || 'normal'] || 'source-over';
    ctx.translate((item.x + anim.dx) * W, (item.y + anim.dy) * H);
    const rotation = (item.rotation || 0) + anim.rotation;
    if (rotation) ctx.rotate(rotation * Math.PI / 180);
    const scale = Math.max(0.02, item.scale || 1) * anim.scale;
    ctx.scale(scale, scale);
    if (item.kind === 'text') drawText(ctx, item, H);
    else if (media && media.width > 0 && media.height > 0) {
      const fit = Math.min(W / media.width, H / media.height);
      const w = media.width * fit, h = media.height * fit;
      try { ctx.drawImage(media.source, -w / 2, -h / 2, w, h); } catch { /* frame not ready */ }
    }
    ctx.restore();
    drawn++;
  }
  return drawn;
}

/** Approximate on-canvas size of an item (fractions of the canvas) for selection boxes. */
export function overlayBounds(item: MVOverlayItem, W: number, H: number, mediaAspect = 16 / 9): { w: number; h: number } {
  if (item.kind === 'text') {
    const size = (item.fontSize ?? 0.09) * H * (item.scale || 1);
    const lines = (item.text || '').split('\n');
    const longest = Math.max(1, ...lines.map(line => line.length));
    return { w: Math.min(1.2, longest * size * 0.58 / W), h: lines.length * size * 1.18 / H };
  }
  const fit = Math.min(W / mediaAspect, H);
  return { w: mediaAspect * fit * (item.scale || 1) / W, h: fit * (item.scale || 1) / H };
}
