import React, { useState } from 'react';
import { Move3D, Orbit, Rotate3D, Scaling } from 'lucide-react';
import Stage3D from '../Stage3D';
import type { StageTransformMode } from '../three/TransformModeToolbar';
import type { Frame, Performer, ProjectDocument } from '../../types';
import { changeFrame, updateActor } from '../../mobile/choreography';

type Props = Omit<React.ComponentProps<typeof Stage3D>, 'onUpdatePerformer' | 'onRemovePerformer'> & {
  doc: ProjectDocument;
  frame: Frame;
  commit: (next: ProjectDocument) => void;
};

export default function MobileStage3D({ doc, frame, commit, ...props }: Props) {
  const [mode, setMode] = useState<StageTransformMode>('navigate');
  const [rotation, setRotation] = useState<Record<string, number>>();
  const [resized, setResized] = useState<Performer>();
  const actor = doc.performers.find((p) => p.id === props.selectedIds[0]);
  const canTransform =
    actor?.type === 'prop' && props.selectedIds.length === 1 && !props.lockedPerformerIds?.includes(actor.id);
  return (
    <div className="mobile-three">
      <Stage3D
        {...props}
        transformMode={mode}
        dragEnabled={mode === 'translate'}
        fitToViewport
        shortcutsEnabled={false}
        performers={resized ? doc.performers.map((p) => (p.id === resized.id ? resized : p)) : doc.performers}
        rotations={rotation ? { ...props.rotations, ...rotation } : props.rotations}
        onRotationChange={(id, value) => setRotation({ [id]: value })}
        onRotationEnd={(id, value) => {
          setRotation(undefined);
          if (props.readonly || props.lockedPerformerIds?.includes(id)) return;
          commit(changeFrame(doc, frame.id, { rotations: { ...frame.rotations, [id]: value } }));
        }}
        onUpdatePerformer={(id, patch) => {
          if (actor?.id === id) setResized({ ...actor, ...patch });
        }}
        onResizeEnd={(id, dimensions) => {
          setResized(undefined);
          if (canTransform && actor?.id === id && !props.readonly)
            commit(updateActor(doc, actor, dimensions));
        }}
        onRemovePerformer={(id) => props.onOpenPerformerEditor?.(id)}
      />
      {!props.readonly && (
        <div className="mobile-three-tools">
          {(
            [
              ['navigate', '观察', Orbit],
              ['translate', '位移', Move3D],
              ['rotate', '旋转', Rotate3D],
              ['scale', '缩放', Scaling],
            ] as const
          ).map(([value, label, Icon]) => (
            <button
              key={value}
              aria-label={'3D ' + label}
              aria-pressed={mode === value}
              disabled={!canTransform && (value === 'rotate' || value === 'scale')}
              onClick={() => setMode(value)}
            >
              <Icon size={16} />
              {label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
