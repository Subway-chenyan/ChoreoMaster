import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useThree } from '@react-three/fiber';
import { Grid, OrbitControls, TransformControls } from '@react-three/drei';
import * as THREE from 'three';
import type { ParametricModelRecipe } from '../../types';
import { applyPartPose, createParametricModel, disposeModelObject } from '../../utils/model-runtime';
import type { ObjectTransformMode } from '../three/TransformModeToolbar';

export type ModelView = 'all' | 'selection' | 'front' | 'top' | 'side' | 'home';

interface PreviewProps {
  recipe: ParametricModelRecipe;
  selectedId: string | null;
  mode: ObjectTransformMode;
  snap: boolean;
  viewRequest: { view: ModelView };
  onSelect: (id: string | null) => void;
  onTransform: (id: string, object: THREE.Object3D) => void;
  onDragging: (dragging: boolean) => void;
}

function findPartId(object: THREE.Object3D | null): string | null {
  for (let node = object; node; node = node.parent) {
    if (node.userData.modelPartId) return node.userData.modelPartId;
  }
  return null;
}

export default function ModelPreview({ recipe, selectedId, mode, snap, viewRequest, onSelect, onTransform, onDragging }: PreviewProps) {
  const { camera, gl, invalidate } = useThree();
  // 连续改名、移动、旋转或缩放时复用几何体和纹理。配方中的部件按不可变方式更新。
  const [source, setSource] = useState(recipe);
  if (source.parts.length !== recipe.parts.length || recipe.parts.some((part, i) => {
    const old = source.parts[i];
    return old.id !== part.id || old.parentId !== part.parentId || old.geometry !== part.geometry || old.material !== part.material;
  })) setSource(recipe);
  const model = useMemo(() => createParametricModel(source, () => invalidate()), [source, invalidate]);
  const objects = useMemo(() => new Map(model.getObjectsByProperty('type', 'Group')
    .map(group => [String(group.userData.modelPartId), group])), [model]);
  const selectedObject = selectedId ? objects.get(selectedId) : undefined;
  const orbit = useRef<React.ElementRef<typeof OrbitControls>>(null);
  const outline = useRef<THREE.BoxHelper>(null);
  const request = useRef<PreviewProps['viewRequest'] | null>(null);
  const pointer = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null);
  const dragging = useRef(false);
  const [isTransforming, setIsTransforming] = useState(false);
  const [generation, setGeneration] = useState(0);

  useEffect(() => () => disposeModelObject(model), [model]);

  useLayoutEffect(() => {
    model.position.copy(recipe.origin).negate();
    for (const part of recipe.parts) {
      const group = objects.get(part.id);
      if (group) applyPartPose(group, part);
    }
    model.updateMatrixWorld(true);
    outline.current?.update();
    invalidate();
  }, [model, objects, recipe, invalidate]);

  // 只响应显式取景请求，数值编辑时保持用户当前的观察角度与距离。
  useLayoutEffect(() => {
    const controls = orbit.current;
    if (!controls || request.current === viewRequest || !(camera instanceof THREE.PerspectiveCamera)) return;
    request.current = viewRequest;
    const { view } = viewRequest;
    model.updateMatrixWorld(true);
    const target = view === 'selection' && selectedObject ? selectedObject : model;
    const bounds = new THREE.Box3().setFromObject(target, true);
    const center = bounds.getCenter(new THREE.Vector3());
    const halfAngle = Math.atan(Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * Math.min(1, camera.aspect));
    const radius = Math.max(0.05, bounds.getSize(new THREE.Vector3()).length() / 2);
    const distance = radius * 1.18 / Math.sin(halfAngle);
    const direction = camera.position.clone().sub(controls.target);
    if (view === 'home') direction.set(4, 3, 6);
    if (view === 'front') direction.set(0, 0, 1);
    if (view === 'top') direction.set(0, 1, 0.00001);
    if (view === 'side') direction.set(1, 0, 0);
    controls.target.copy(center);
    controls.maxDistance = Math.max(100, distance * 4);
    camera.far = Math.max(1000, distance * 10);
    camera.updateProjectionMatrix();
    camera.position.copy(center).addScaledVector(direction.normalize(), distance);
    controls.update();
    invalidate();
  }, [camera, model, selectedObject, viewRequest, invalidate]);

  const finishTransform = useCallback(() => {
    if (!dragging.current) return;
    dragging.current = false;
    pointer.current = null;
    setIsTransforming(false);
    onDragging(false);
    if (selectedId && selectedObject) onTransform(selectedId, selectedObject);
  }, [selectedId, selectedObject, onTransform, onDragging]);

  useEffect(() => {
    const canvas = gl.domElement;
    const raycaster = new THREE.Raycaster();
    const down = (event: PointerEvent) => {
      if (dragging.current) return;
      if (event.button !== 0 || !event.isPrimary) {
        pointer.current = null;
        return;
      }
      pointer.current = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
    };
    const move = (event: PointerEvent) => {
      const start = pointer.current;
      if (start?.id !== event.pointerId) return;
      if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 4) start.moved = true;
    };
    // 控制轴先处理按下，只有未发生变换、未拖动相机的短点击才做一次拾取。
    const up = (event: PointerEvent) => {
      const start = pointer.current;
      if (start?.id !== event.pointerId || dragging.current) return;
      move(event);
      pointer.current = null;
      if (start.moved || event.button !== 0) return;
      const rect = canvas.getBoundingClientRect();
      const x = (event.clientX - rect.left) / rect.width;
      const y = (event.clientY - rect.top) / rect.height;
      if (x < 0 || x > 1 || y < 0 || y > 1) return;
      raycaster.setFromCamera(new THREE.Vector2(x * 2 - 1, 1 - y * 2), camera);
      const hit = raycaster.intersectObject(model, true)[0];
      onSelect(hit ? findPartId(hit.object) : null);
    };
    const cancel = (event?: PointerEvent) => {
      if (event && pointer.current?.id !== event.pointerId) return;
      pointer.current = null;
      if (!dragging.current) return;
      finishTransform();
      // three-stdlib 在取消和切出窗口时收不到 pointerup，重建控制器以清空内部拖动态。
      setGeneration(value => value + 1);
    };
    const blur = () => cancel();
    canvas.addEventListener('pointerdown', down, true);
    canvas.addEventListener('pointercancel', cancel);
    canvas.addEventListener('lostpointercapture', cancel);
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('blur', blur);
    return () => {
      canvas.removeEventListener('pointerdown', down, true);
      canvas.removeEventListener('pointercancel', cancel);
      canvas.removeEventListener('lostpointercapture', cancel);
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('blur', blur);
    };
  }, [camera, finishTransform, gl, model, onSelect]);

  return (
    <>
      <hemisphereLight intensity={1.65} groundColor="#a1b1cf" />
      <directionalLight position={[6, 10, 8]} intensity={2.1} />
      <directionalLight position={[-4, 2, -6]} intensity={1.2} color="#dbeafe" />
      <Grid args={[60, 60]} cellSize={0.25} sectionSize={1} cellColor="#36445e" sectionColor="#64748b" fadeDistance={28} />
      <primitive object={model} />
      {selectedObject && (
        <>
          <boxHelper ref={outline} args={[selectedObject, 0x60a5fa]} material-transparent material-opacity={0.65} />
          <TransformControls
            key={generation}
            domElement={gl.domElement}
            object={selectedObject}
            mode={mode}
            translationSnap={snap ? 0.1 : null}
            rotationSnap={snap ? THREE.MathUtils.degToRad(5) : null}
            scaleSnap={snap ? 0.1 : null}
            onMouseDown={() => {
              dragging.current = true;
              setIsTransforming(true);
              onDragging(true);
              if (pointer.current) gl.domElement.setPointerCapture(pointer.current.id);
            }}
            onObjectChange={() => outline.current?.update()}
            onMouseUp={finishTransform}
          />
        </>
      )}
      <OrbitControls ref={orbit} makeDefault domElement={gl.domElement} enabled={!isTransforming} minDistance={0.05} enableDamping={false} />
    </>
  );
}
