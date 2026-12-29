import React, { useEffect, useLayoutEffect, useRef } from 'react';
import { Html } from '@react-three/drei';
import { advanceDialRotation, dialPointerDegrees, snapDialRotation } from '../utils/three-interaction';

interface DialProps {
  pivot: [number, number, number];
  rotation: number;
  snap: boolean;
  onStart?: () => void;
  onChange?: (degrees: number) => void;
  onEnd?: (degrees: number) => void;
  onTransformingChange: (active: boolean) => void;
}

interface DialDrag {
  pointerId: number;
  x: number;
  y: number;
  previous: number | null;
  raw: number;
  value: number;
}

export default function StageRotationDial({
  pivot, rotation, snap, onStart, onChange, onEnd, onTransformingChange,
}: DialProps) {
  const drag = useRef<DialDrag | null>(null);
  const finish = useRef(() => {});
  useLayoutEffect(() => {
    finish.current = () => {
      const active = drag.current;
      if (!active) return;
      drag.current = null;
      onEnd?.(active.value);
      onTransformingChange(false);
    };
  });

  useEffect(() => {
    const end = () => finish.current();
    window.addEventListener('blur', end);
    return () => {
      window.removeEventListener('blur', end);
      end();
    };
  }, []);

  const start = (event: React.PointerEvent<SVGCircleElement>) => {
    event.stopPropagation();
    if (event.button !== 0 || !event.isPrimary || drag.current) return;
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      pointerId: event.pointerId, x, y,
      previous: dialPointerDegrees(event.clientX - x, event.clientY - y),
      raw: rotation, value: rotation,
    };
    onTransformingChange(true);
    onStart?.();
  };

  const move = (event: React.PointerEvent<SVGCircleElement>) => {
    const active = drag.current;
    if (active?.pointerId !== event.pointerId) return;
    event.stopPropagation();
    const angle = dialPointerDegrees(event.clientX - active.x, event.clientY - active.y);
    const raw = advanceDialRotation(active.raw, active.previous, angle);
    active.previous = angle;
    if (raw === active.raw) return;
    active.raw = raw;
    // 吸附只影响输出，不能抹掉每次小于 5° 的移动。
    const value = snapDialRotation(raw, snap);
    if (active.value === value) return;
    active.value = value;
    onChange?.(value);
  };

  const end = (event: React.PointerEvent<SVGCircleElement>) => {
    if (drag.current?.pointerId !== event.pointerId) return;
    event.stopPropagation();
    if (event.type === 'pointerup') move(event);
    finish.current();
  };

  return (
    <Html position={pivot} center zIndexRange={[16, 15]} style={{ position: 'absolute', pointerEvents: 'none' }}>
      <svg width="164" height="164" viewBox="-82 -82 164 164" fill="none" className="select-none">
        <circle r="66" stroke="#020617" strokeWidth="7" opacity=".75" />
        <circle r="66" stroke="#5eead4" strokeWidth="3" />
        {Array.from({ length: 24 }, (_, i) => (
          <path key={i} d={i % 6 ? 'M0 -64v4' : 'M0 -64v9'} transform={`rotate(${i * 15})`}
            stroke="#ccfbf1" strokeWidth={i % 6 ? 1 : 2} />
        ))}
        <circle cy="-66" r="6" fill="white" stroke="#0f766e" strokeWidth="2" transform={`rotate(${rotation})`} />
        <circle r="3" fill="white" stroke="#0f766e" />
        <circle r="66" stroke="transparent" strokeWidth="24" aria-label="连续旋转道具"
          style={{ pointerEvents: 'stroke', touchAction: 'none', cursor: 'grab' }}
          onPointerDown={start} onPointerMove={move} onPointerUp={end}
          onLostPointerCapture={end} onPointerCancel={end} onClick={event => event.stopPropagation()} />
      </svg>
    </Html>
  );
}
