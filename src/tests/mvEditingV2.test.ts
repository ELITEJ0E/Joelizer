import assert from 'node:assert/strict';
import { animationState, REST_STATE } from '../lib/mvAnimation';
import { clipFilterString, pickClipLook } from '../lib/mvClipLook';
import { overlaysAt, defaultTextOverlay, overlayBounds } from '../lib/mvOverlays';
import { MV_TRANSITIONS } from '../lib/mvTransitions';
import { getEffectiveMVTransition } from '../lib/mvTransitionSettings';
import { useMVStore, type TimelineClip } from '../store/useMVStore';

// Animations: at rest in the middle, hidden at the very start/end, and deterministic.
assert.deepEqual(animationState('fade', 'fade', 0.5, 2, 4), REST_STATE);
assert.equal(animationState('fade', 'none', 0.5, 0, 4).alpha, 0);
assert.ok(animationState('none', 'fade', 0.5, 3.99, 4).alpha < 0.1);
assert.ok(animationState('slide-left', 'none', 0.5, 0.1, 4).dx < 0);
assert.deepEqual(animationState('pop', 'spin', 0.4, 0.2, 3), animationState('pop', 'spin', 0.4, 0.2, 3));
// Animation length never exceeds half of a short item.
assert.deepEqual(animationState('fade', 'fade', 2, 0.5, 1), REST_STATE);

// Look: untouched clips cost nothing; presets scale with strength.
assert.equal(clipFilterString({}, 1080), '');
assert.equal(clipFilterString({ brightness: 1, contrast: 1, saturation: 1, filterPreset: 'none' }, 1080), '');
assert.match(clipFilterString({ filterPreset: 'mono' }, 1080), /grayscale\(1\.000\)/);
assert.match(clipFilterString({ filterPreset: 'mono', filterStrength: 0.5 }, 1080), /grayscale\(0\.500\)/);
assert.equal(clipFilterString({ filterPreset: 'mono', filterStrength: 0 }, 1080), '');
assert.match(clipFilterString({ blur: 0.01 }, 1000), /blur\(10\.00px\)/);
assert.deepEqual(pickClipLook({ id: 'x', opacity: 0.5, rotation: 3, startTime: 1 } as never), { opacity: 0.5, rotation: 3 });

// Overlays: active window is [start, end).
const title = defaultTextOverlay(2, 3);
assert.equal(overlaysAt([title], 1.99).length, 0);
assert.equal(overlaysAt([title], 2).length, 1);
assert.equal(overlaysAt([title], 5).length, 0);
assert.ok(overlayBounds(title, 1920, 1080).w > 0);

// Every listed transition is accepted for a manually chosen clip.
for (const option of MV_TRANSITIONS) {
  assert.equal(getEffectiveMVTransition({ transition: option.id, transitionManuallyEdited: true }, true, 'crossfade', 0.5).type, option.id);
}

// Timeline edits.
const clip = (id: string, start: number, end: number, extra: Partial<TimelineClip> = {}): TimelineClip =>
  ({ id, assetId: 'a', startTime: start, endTime: end, trimStart: 10, trimEnd: 10 + (end - start), ...extra });
const reset = (clips: TimelineClip[]) => useMVStore.setState({ timelineClips: clips, magneticTimeline: false, selectedClipId: null });
const times = () => useMVStore.getState().timelineClips.map(c => [c.id, c.startTime, c.endTime]);

reset([clip('a', 0, 2), clip('b', 2, 5), clip('c', 5, 6), clip('d', 6, 9)]);
assert.equal(useMVStore.getState().removeTimelineClips(['b', 'c']), 2);
assert.deepEqual(times(), [['a', 0, 2], ['d', 6, 9]], 'plain delete leaves the gap');

reset([clip('a', 0, 2), clip('b', 2, 5), clip('c', 5, 6), clip('d', 6, 9)]);
useMVStore.getState().removeTimelineClips(['b'], true);
assert.deepEqual(times(), [['a', 0, 2], ['c', 2, 3], ['d', 3, 6]], 'ripple delete closes the gap');

reset([clip('a', 0, 2), clip('b', 2, 5, { locked: true }), clip('c', 5, 6)]);
assert.equal(useMVStore.getState().removeTimelineClips(['b'], true), 0, 'locked clips are not deleted');
reset([clip('a', 0, 2), clip('b', 2, 5), clip('c', 5, 6, { locked: true }), clip('d', 6, 9)]);
useMVStore.getState().removeTimelineClips(['a'], true);
assert.deepEqual(times(), [['b', 0, 3], ['c', 5, 6], ['d', 6, 7 + 2]], 'a locked clip stays put and nothing overlaps it');

reset([clip('a', 0, 4), clip('b', 4, 6)]);
assert.equal(useMVStore.getState().trimClipAtPlayhead('a', 'left', 1), true);
let a = useMVStore.getState().timelineClips[0];
assert.deepEqual([a.startTime, a.endTime, a.trimStart], [1, 4, 11], 'Q keeps the remaining frames in place');
reset([clip('a', 0, 4), clip('b', 4, 6)]);
useMVStore.getState().trimClipAtPlayhead('a', 'left', 1, true);
assert.deepEqual(times(), [['a', 0, 3], ['b', 3, 5]], 'Q with ripple pulls everything earlier');
assert.equal(useMVStore.getState().timelineClips[0].trimStart, 11);
reset([clip('a', 0, 4, { speed: 2, trimEnd: 18 }), clip('b', 4, 6)]);
useMVStore.getState().trimClipAtPlayhead('a', 'right', 3, true);
a = useMVStore.getState().timelineClips[0];
assert.deepEqual([a.endTime, a.trimEnd], [3, 16], 'W respects clip speed');
assert.deepEqual(times()[1], ['b', 3, 5]);
assert.equal(useMVStore.getState().trimClipAtPlayhead('a', 'right', 30), false, 'playhead outside the clip does nothing');

reset([clip('a', 1, 2), clip('b', 4, 5), clip('c', 9, 10)]);
useMVStore.getState().closeTimelineGaps();
assert.deepEqual(times(), [['a', 0, 1], ['b', 1, 2], ['c', 2, 3]]);

// Transition length edits stick even on an auto-edited clip.
reset([clip('a', 0, 2, { editOrigin: 'auto' })]);
useMVStore.getState().updateTimelineClip('a', { transition: 'push', transitionDuration: 1.2, transitionManuallyEdited: true });
assert.deepEqual(getEffectiveMVTransition(useMVStore.getState().timelineClips[0], true, 'crossfade', 0.5), { type: 'push', duration: 1.2 });

// Overlay items: add selects, update clamps, remove clears selection.
useMVStore.getState().setOverlayItems([]);
useMVStore.getState().addOverlayItem(title);
assert.equal(useMVStore.getState().selectedOverlayId, title.id);
useMVStore.getState().updateOverlayItem(title.id, { startTime: -3, endTime: -2 });
assert.equal(useMVStore.getState().overlayItems[0].startTime, 0);
assert.ok(useMVStore.getState().overlayItems[0].endTime > 0);
useMVStore.getState().removeOverlayItem(title.id);
assert.equal(useMVStore.getState().selectedOverlayId, null);
console.log('MV editing v2 tests passed');
