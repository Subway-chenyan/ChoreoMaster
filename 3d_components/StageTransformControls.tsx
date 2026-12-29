import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { TransformControls } from '@react-three/drei';
import { useThree } from '@react-three/fiber';
import * as THREE from 'three';
import type { Performer, Position, StageConfig } from '../types';
import type { ObjectTransformMode } from '../components/three/TransformModeToolbar';
import { getTotalStageWidth, mapTo2D, mapTo3D } from '../utils/coordinates';
import { getPropAnchorFromCenter, getPropCenterFromAnchor } from '../utils/prop-pivot';
import StageRotationDial from './StageRotationDial';

interface PerformerDimensions {
  width: number;
  height: number;
  depth: number;
}

interface TransformSession {
  mode: 'translate' | 'scale';
  pointerId: number;
  beforeDimensions: PerformerDimensions;
  lastPosition?: Position;
  lastDimensions?: PerformerDimensions;
}

interface StageTransformControlsProps {
  performer: Performer;
  position: Position;
  rotationDeg: number;
  platformLift: number;
  stageConfig: StageConfig;
  mode: ObjectTransformMode;
  snap: boolean;
  gridScale: number;
  onPositionChange: (position: Position) => void;
  onDragStart?: () => void;
  onDragEnd?: (position?: Position) => void;
  onRotationStart?: () => void;
  onRotationChange?: (rotation: number) => void;
  onRotationEnd?: (rotation: number) => void;
  onResizeStart?: () => void;
  onResizeChange?: (dimensions: PerformerDimensions) => void;
  onResizeEnd?: (dimensions: PerformerDimensions) => void;
  onTransformingChange: (transforming: boolean) => void;
}

function normalizeDimension(value: number): number {
  return Math.round(Math.max(0.05, value) * 10_000) / 10_000;
}

const StageTransformControls: React.FC<StageTransformControlsProps> = (props) => {
  if (props.mode !== 'rotate') return <AxisControls {...props} mode={props.mode} />;
  const { position, performer, platformLift, stageConfig } = props;
  // 队形中保存的是铰链坐标。圆环固定在支点上，不随几何中心绕行。
  const [x, y, z] = mapTo3D(position, stageConfig);
  return (
    <StageRotationDial
      pivot={[x, y + platformLift + (performer.height || 1) / 2, z]}
      rotation={props.rotationDeg}
      snap={props.snap}
      onStart={props.onRotationStart}
      onChange={props.onRotationChange}
      onEnd={props.onRotationEnd}
      onTransformingChange={props.onTransformingChange}
    />
  );
};

const AxisControls: React.FC<StageTransformControlsProps & { mode: 'translate' | 'scale' }> = ({
  performer,
  position,
  rotationDeg,
  platformLift,
  stageConfig,
  mode,
  snap,
  gridScale,
  onPositionChange,
  onDragStart,
  onDragEnd,
  onResizeStart,
  onResizeChange,
  onResizeEnd,
  onTransformingChange,
}) => {
  const { gl } = useThree();
  const [proxy, setProxy] = useState<THREE.Group | null>(null);
  const sessionRef = useRef<TransformSession | null>(null);
  const pointerDown = useRef<PointerEvent | null>(null);
  const controlsRef = useRef<React.ElementRef<typeof TransformControls>>(null);
  const [generation, setGeneration] = useState(0);

  const getWorldPosition = useCallback((dimensions: PerformerDimensions = {
    width: performer.width || 1,
    height: performer.height || 1,
    depth: performer.depth || 1,
  }) => {
    const center = getPropCenterFromAnchor(
      position,
      rotationDeg,
      { ...performer, width: dimensions.width },
      stageConfig,
    );
    const [x, y, z] = mapTo3D({
      ...center,
      z: (center.z || 0) + platformLift,
    }, stageConfig);
    return new THREE.Vector3(x, y + dimensions.height / 2, z);
  }, [performer, platformLift, position, rotationDeg, stageConfig]);

  useLayoutEffect(() => {
    if (!proxy || sessionRef.current) return;
    proxy.position.copy(getWorldPosition());
    proxy.rotation.set(0, -THREE.MathUtils.degToRad(rotationDeg), 0);
    proxy.scale.set(1, 1, 1);
  }, [getWorldPosition, proxy, rotationDeg]);

  const applyCurrentTransform = useCallback(() => {
    const session = sessionRef.current;
    if (!proxy || !session) return;

    if (session.mode === 'translate') {
      const x = THREE.MathUtils.clamp(proxy.position.x, -getTotalStageWidth(stageConfig) / 2, getTotalStageWidth(stageConfig) / 2);
      const z = THREE.MathUtils.clamp(proxy.position.z, -stageConfig.depth / 2, stageConfig.depth / 2);
      proxy.position.x = x;
      proxy.position.z = z;
      const center = mapTo2D(x, position.z || 0, z, stageConfig);
      const nextPosition = getPropAnchorFromCenter(center, rotationDeg, performer, stageConfig);
      session.lastPosition = nextPosition;
      onPositionChange(nextPosition);
      return;
    }

    const base = session.beforeDimensions;
    let scaleX = Math.max(0.05 / base.width, Math.abs(proxy.scale.x));
    let scaleY = Math.max(0.05 / base.height, Math.abs(proxy.scale.y));
    let scaleZ = Math.max(0.05 / base.depth, Math.abs(proxy.scale.z));
    if (performer.modelAspectLocked !== false) {
      const ratio = [scaleX, scaleY, scaleZ].reduce((selected, candidate) => (
        Math.abs(candidate - 1) > Math.abs(selected - 1) ? candidate : selected
      ), 1);
      scaleX = ratio;
      scaleY = ratio;
      scaleZ = ratio;
    }
    proxy.scale.set(scaleX, scaleY, scaleZ);
    const dimensions = {
      width: normalizeDimension(base.width * scaleX),
      height: normalizeDimension(base.height * scaleY),
      depth: normalizeDimension(base.depth * scaleZ),
    };
    proxy.position.copy(getWorldPosition(dimensions));
    session.lastDimensions = dimensions;
    onResizeChange?.(dimensions);
  }, [getWorldPosition, onPositionChange, onResizeChange, performer, position.z, proxy, rotationDeg, stageConfig]);

  const startTransform = useCallback(() => {
    const event = pointerDown.current;
    if (!proxy || sessionRef.current || !event) return;
    // 控制轴在 canvas 上先命中，阻止同一次按下冒泡到外层的舞台拾取器。
    event.stopPropagation();
    gl.domElement.setPointerCapture(event.pointerId);
    const beforeDimensions = {
      width: performer.width || 1,
      height: performer.height || 1,
      depth: performer.depth || 1,
    };
    sessionRef.current = { mode, beforeDimensions, pointerId: event.pointerId };
    onTransformingChange(true);
    if (mode === 'translate') onDragStart?.();
    if (mode === 'scale') onResizeStart?.();
  }, [gl, mode, onDragStart, onResizeStart, onTransformingChange, performer.depth, performer.height, performer.width, proxy]);

  const finishTransform = useCallback(() => {
    const session = sessionRef.current;
    if (!session) return;
    sessionRef.current = null;
    onTransformingChange(false);
    if (session.mode === 'translate') onDragEnd?.(session.lastPosition);
    if (session.mode === 'scale') onResizeEnd?.(session.lastDimensions ?? session.beforeDimensions);
    if (proxy) proxy.scale.set(1, 1, 1);
  }, [onDragEnd, onResizeEnd, onTransformingChange, proxy]);

  const finishRef = useRef(finishTransform);
  useLayoutEffect(() => { finishRef.current = finishTransform; });

  useEffect(() => {
    if (!proxy) return;
    const canvas = gl.domElement;
    const controls = controlsRef.current;
    const rememberPointer = (event: PointerEvent) => {
      if (!event.isPrimary || sessionRef.current) {
        event.stopImmediatePropagation();
        return;
      }
      pointerDown.current = event;
    };
    const handlePointerTermination = (event?: PointerEvent) => {
      const session = sessionRef.current;
      if (!session || (event && event.pointerId !== session.pointerId)) return;
      finishRef.current();
      // 取消时 three-stdlib 没有收到 pointerup，需释放其文档监听和拖动态。
      setGeneration(value => value + 1);
    };
    const blur = () => handlePointerTermination();
    canvas.addEventListener('pointerdown', rememberPointer, true);
    canvas.addEventListener('pointercancel', handlePointerTermination);
    canvas.addEventListener('lostpointercapture', handlePointerTermination);
    window.addEventListener('blur', blur);
    return () => {
      canvas.removeEventListener('pointerdown', rememberPointer, true);
      canvas.removeEventListener('pointercancel', handlePointerTermination);
      canvas.removeEventListener('lostpointercapture', handlePointerTermination);
      window.removeEventListener('blur', blur);
      finishRef.current();
      controls?.dispose();
    };
  }, [generation, gl, proxy]);

  return (
    <>
      <group ref={setProxy} visible={false} />
      {proxy && (
        <TransformControls
          key={generation}
          ref={controlsRef}
          domElement={gl.domElement}
          object={proxy}
          mode={mode}
          space={mode === 'translate' ? 'world' : 'local'}
          size={0.82}
          showY={mode !== 'translate'}
          translationSnap={snap ? gridScale : null}
          scaleSnap={snap ? 0.1 : null}
          onMouseDown={startTransform}
          onObjectChange={applyCurrentTransform}
          onMouseUp={finishTransform}
        />
      )}
    </>
  );
};

export default StageTransformControls;
