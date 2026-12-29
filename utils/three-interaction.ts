export interface ThreeInteractionPolicyInput {
  dragEnabled: boolean;
  readonly: boolean;
  isDragging: boolean;
}

export interface ThreeInteractionPolicy {
  canDragObjects: boolean;
  enableRotate: boolean;
  enablePan: boolean;
  enableZoom: boolean;
}

export function resolveThreeInteractionPolicy(
  input: ThreeInteractionPolicyInput,
): ThreeInteractionPolicy {
  const canDragObjects = input.dragEnabled && !input.readonly;
  return {
    canDragObjects,
    enableRotate: !canDragObjects && !input.isDragging,
    enablePan: !input.isDragging,
    enableZoom: true,
  };
}

export function canStartThreeObjectDrag(input: {
  dragEnabled: boolean;
  readonly: boolean;
  button: number;
}): boolean {
  return input.dragEnabled && !input.readonly && input.button === 0;
}

export function isMatchingCapturedPointer(
  capturedPointerId: number | null | undefined,
  eventPointerId: number,
): boolean {
  return capturedPointerId === eventPointerId;
}

// 指针进入圆心附近时先断开采样，防止穿过圆心造成半圈突跳。
export function dialPointerDegrees(x: number, y: number): number | null {
  return x * x + y * y < 12 * 12 ? null : Math.atan2(y, x) * 180 / Math.PI;
}

export function advanceDialRotation(
  rotation: number, previous: number | null, current: number | null,
): number {
  if (previous === null || current === null) return rotation;
  const delta = current - previous;
  return rotation + (delta > 180 ? delta - 360 : delta < -180 ? delta + 360 : delta);
}

export function snapDialRotation(rotation: number, snap: boolean): number {
  return snap ? Math.round(rotation / 5) * 5 : Math.round(rotation * 10) / 10;
}

export function resolveThreeHeightFromPointerDrag(input: {
  startHeight: number;
  startClientY: number;
  currentClientY: number;
  cameraDistance: number;
}): number {
  const cameraDistance = Math.max(5, Math.min(80, input.cameraDistance));
  const metersPerPixel = cameraDistance / 500;
  const height = input.startHeight
    + (input.startClientY - input.currentClientY) * metersPerPixel;
  return Math.max(0, Math.min(10, height));
}
