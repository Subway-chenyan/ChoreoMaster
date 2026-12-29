import type { ThreeEvent } from '@react-three/fiber';
import * as THREE from 'three';
import type { Position, StageConfig } from '../types';
import { getTotalStageWidth, mapTo2D } from '../utils/coordinates';

// 前景被锁定或不能拖动时，后面的对象也不能接手同一次按下。
export function isFrontStageHit(event: ThreeEvent<PointerEvent>): boolean {
  return event.nativeEvent.isPrimary && event.intersections[0]?.eventObject === event.eventObject;
}

export function stageDragPosition(
  event: ThreeEvent<PointerEvent>,
  capture: { pointerId: number; x: number; y: number } | null,
  started: boolean,
  plane: THREE.Plane,
  offset: THREE.Vector3,
  height: number,
  config: StageConfig,
): Position | undefined {
  if (!capture || capture.pointerId !== event.pointerId) return;
  if (!started && Math.hypot(event.clientX - capture.x, event.clientY - capture.y) < 3) return;
  const hit = event.ray.intersectPlane(plane, new THREE.Vector3());
  if (!hit) return;
  event.stopPropagation();
  hit.sub(offset);
  const halfWidth = getTotalStageWidth(config) / 2;
  return mapTo2D(
    THREE.MathUtils.clamp(hit.x, -halfWidth, halfWidth),
    height,
    THREE.MathUtils.clamp(hit.z, -config.depth / 2, config.depth / 2),
    config,
  );
}
