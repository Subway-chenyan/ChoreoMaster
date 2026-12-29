import assert from 'node:assert/strict';
import test from 'node:test';
import {
  advanceDialRotation,
  canStartThreeObjectDrag,
  dialPointerDegrees,
  isMatchingCapturedPointer,
  resolveThreeHeightFromPointerDrag,
  resolveThreeInteractionPolicy,
  snapDialRotation,
} from '../utils/three-interaction.ts';
import {
  getPropAnchorFromCenter,
  getPropCenterFromAnchor,
} from '../utils/prop-pivot.ts';

test('旋转环跨越 ±180° 时允许连续多圈并保留反转方向', () => {
  assert.equal(advanceDialRotation(179, 179, -178), 182);
  assert.equal(advanceDialRotation(-179, -179, 178), -182);
  assert.equal(advanceDialRotation(720, 0, 180), 900);
  assert.equal(advanceDialRotation(0, 0, -180), -180);
  let raw = 270;
  let previous: number | null = 0;
  for (let degrees = 1; degrees <= 810; degrees++) {
    const radians = degrees * Math.PI / 180;
    const current = dialPointerDegrees(66 * Math.cos(radians), 66 * Math.sin(radians));
    assert.notEqual(current, null);
    raw = advanceDialRotation(raw, previous, current);
    previous = current;
  }
  assert.equal(snapDialRotation(raw, true), 1080);
  assert.equal(snapDialRotation(-453, true), -455);
  assert.equal(snapDialRotation(271.21, false), 271.2);
});

test('穿过圆心时中断角度采样，离开圆心后重新跟随', () => {
  const center = dialPointerDegrees(2, 3);
  assert.equal(center, null);
  assert.equal(advanceDialRotation(-450, 179, center), -450);
  assert.equal(advanceDialRotation(-450, center, 0), -450);
  assert.equal(advanceDialRotation(-450, 0, 10), -440);
});

test('3D preview is safe by default and keeps camera navigation enabled', () => {
  assert.deepEqual(resolveThreeInteractionPolicy({
    dragEnabled: false,
    readonly: false,
    isDragging: false,
  }), {
    canDragObjects: false,
    enableRotate: true,
    enablePan: true,
    enableZoom: true,
  });
});

test('3D drag editing replaces primary camera rotation with object movement', () => {
  assert.deepEqual(resolveThreeInteractionPolicy({
    dragEnabled: true,
    readonly: false,
    isDragging: false,
  }), {
    canDragObjects: true,
    enableRotate: false,
    enablePan: true,
    enableZoom: true,
  });
});

test('playback read-only mode overrides the requested drag mode', () => {
  assert.deepEqual(resolveThreeInteractionPolicy({
    dragEnabled: true,
    readonly: true,
    isDragging: false,
  }), {
    canDragObjects: false,
    enableRotate: true,
    enablePan: true,
    enableZoom: true,
  });
});

test('active object movement temporarily disables camera pan', () => {
  const policy = resolveThreeInteractionPolicy({
    dragEnabled: true,
    readonly: false,
    isDragging: true,
  });
  assert.equal(policy.enablePan, false);
  assert.equal(policy.enableRotate, false);
});

test('transform controls temporarily disable camera rotation without enabling plane drag', () => {
  const policy = resolveThreeInteractionPolicy({
    dragEnabled: false,
    readonly: false,
    isDragging: true,
  });
  assert.equal(policy.canDragObjects, false);
  assert.equal(policy.enableRotate, false);
  assert.equal(policy.enablePan, false);
});

test('only a primary button can start an enabled writable object drag', () => {
  assert.equal(canStartThreeObjectDrag({ dragEnabled: true, readonly: false, button: 0 }), true);
  assert.equal(canStartThreeObjectDrag({ dragEnabled: false, readonly: false, button: 0 }), false);
  assert.equal(canStartThreeObjectDrag({ dragEnabled: true, readonly: true, button: 0 }), false);
  assert.equal(canStartThreeObjectDrag({ dragEnabled: true, readonly: false, button: 1 }), false);
  assert.equal(canStartThreeObjectDrag({ dragEnabled: true, readonly: false, button: 2 }), false);
  assert.equal(canStartThreeObjectDrag({ dragEnabled: true, readonly: false, button: -1 }), false);
});

test('only the captured pointer can terminate an active object drag', () => {
  assert.equal(isMatchingCapturedPointer(7, 7), true);
  assert.equal(isMatchingCapturedPointer(7, 8), false);
  assert.equal(isMatchingCapturedPointer(null, 7), false);
});

test('performer height drag uses client-pixel direction and camera-distance scaling', () => {
  assert.equal(resolveThreeHeightFromPointerDrag({
    startHeight: 2,
    startClientY: 300,
    currentClientY: 250,
    cameraDistance: 20,
  }), 4);
  assert.equal(resolveThreeHeightFromPointerDrag({
    startHeight: 2,
    startClientY: 300,
    currentClientY: 350,
    cameraDistance: 20,
  }), 0);
});

test('performer height drag clamps height and extreme camera distances', () => {
  assert.equal(resolveThreeHeightFromPointerDrag({
    startHeight: 9,
    startClientY: 300,
    currentClientY: 200,
    cameraDistance: 1_000,
  }), 10);
  assert.equal(resolveThreeHeightFromPointerDrag({
    startHeight: 1,
    startClientY: 300,
    currentClientY: 400,
    cameraDistance: 1_000,
  }), 0);
});

test('moving a hinged prop center preserves its stored anchor semantics', () => {
  const stageConfig = { width: 20, depth: 10 };
  const performer = { id: 'door', width: 4, rotationPivot: 'left' as const };
  const anchor = { x: 20, y: 40 };
  const center = getPropCenterFromAnchor(anchor, 90, performer, stageConfig);
  const movedCenter = { ...center, x: center.x + 10, y: center.y - 5 };
  const movedAnchor = getPropAnchorFromCenter(movedCenter, 90, performer, stageConfig);

  assert.deepEqual(movedAnchor, { x: anchor.x + 10, y: anchor.y - 5 });
});
