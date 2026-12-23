/** In/out animations shared by timeline clips and overlay items, in preview and export. */
export type MVAnimation = 'none' | 'fade' | 'zoom-in' | 'zoom-out' | 'slide-left' | 'slide-right' |
  'slide-up' | 'slide-down' | 'spin' | 'pop';
export const MV_ANIMATIONS: { id: MVAnimation; label: string }[] = [
  { id: 'none', label: 'None' }, { id: 'fade', label: 'Fade' },
  { id: 'zoom-in', label: 'Zoom in' }, { id: 'zoom-out', label: 'Zoom out' },
  { id: 'slide-left', label: 'Slide from left' }, { id: 'slide-right', label: 'Slide from right' },
  { id: 'slide-up', label: 'Slide from below' }, { id: 'slide-down', label: 'Slide from above' },
  { id: 'spin', label: 'Spin' }, { id: 'pop', label: 'Pop' }
];
export interface AnimatedState { alpha: number; dx: number; dy: number; scale: number; rotation: number }
export const REST_STATE: AnimatedState = { alpha: 1, dx: 0, dy: 0, scale: 1, rotation: 0 };
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);

/** State at `p` (0 = fully hidden end of the animation, 1 = at rest). dx/dy are fractions of the canvas. */
function pose(kind: MVAnimation, p: number): AnimatedState {
  const e = easeOut(Math.max(0, Math.min(1, p)));
  const away = 1 - e;
  switch (kind) {
    case 'fade': return { ...REST_STATE, alpha: e };
    case 'zoom-in': return { ...REST_STATE, alpha: e, scale: 0.7 + 0.3 * e };
    case 'zoom-out': return { ...REST_STATE, alpha: e, scale: 1.35 - 0.35 * e };
    case 'slide-left': return { ...REST_STATE, alpha: Math.min(1, e * 2), dx: -0.35 * away };
    case 'slide-right': return { ...REST_STATE, alpha: Math.min(1, e * 2), dx: 0.35 * away };
    case 'slide-up': return { ...REST_STATE, alpha: Math.min(1, e * 2), dy: 0.35 * away };
    case 'slide-down': return { ...REST_STATE, alpha: Math.min(1, e * 2), dy: -0.35 * away };
    case 'spin': return { ...REST_STATE, alpha: e, scale: 0.6 + 0.4 * e, rotation: -180 * away };
    case 'pop': {
      // Overshoot then settle; deterministic, no spring simulation.
      const t = Math.max(0, Math.min(1, p));
      const s = t < 0.6 ? 1.15 * easeOut(t / 0.6) : 1.15 - 0.15 * ((t - 0.6) / 0.4);
      return { ...REST_STATE, alpha: Math.min(1, t * 4), scale: s };
    }
    default: return REST_STATE;
  }
}

/** Combined in/out animation state for an item at `local` seconds into a span of `duration`. */
export function animationState(
  animIn: MVAnimation | undefined, animOut: MVAnimation | undefined,
  animDuration: number | undefined, local: number, duration: number
): AnimatedState {
  const len = Math.max(0.05, Math.min(animDuration ?? 0.5, duration / 2));
  let state = REST_STATE;
  if (animIn && animIn !== 'none' && local < len) state = pose(animIn, local / len);
  if (animOut && animOut !== 'none' && local > duration - len) {
    const out = pose(animOut, (duration - local) / len);
    state = { alpha: state.alpha * out.alpha, dx: state.dx + out.dx, dy: state.dy + out.dy,
      scale: state.scale * out.scale, rotation: state.rotation + out.rotation };
  }
  return state;
}
