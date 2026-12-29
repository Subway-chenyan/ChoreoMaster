import React, { useEffect } from 'react';
import { Canvas, useThree } from '@react-three/fiber';
import Scene3D from '../3d_components/Scene3D';
import { Performer, Position, ProjectModelAsset, StageConfig } from '../types';
import { getTotalStageWidth } from '../utils/coordinates';
import TransformModeToolbar, { type StageTransformMode } from './three/TransformModeToolbar';

const STAGE_SHORTCUT_MODES: Partial<Record<string, StageTransformMode>> = {
  q: 'navigate',
  w: 'translate',
  e: 'rotate',
  r: 'scale',
};

function RotationField({ value, commit }: { value: number; commit: (angle: number) => void }) {
  const [draft, setDraft] = React.useState<string | null>(null);
  const cancelled = React.useRef(false);
  const stepClass = 'h-7 rounded-md bg-slate-800 px-2 hover:bg-slate-700';
  return (
    <div className="flex items-center justify-center gap-2 pt-1.5 text-xs text-slate-300">
      <span className="text-[11px] text-slate-400">拖动圆环可连续旋转</span>
      <button type="button" className={stepClass} onClick={() => commit(value - 90)}>−90°</button>
      <label className="flex items-center rounded-md border border-slate-600 bg-slate-950 pr-2 focus-within:border-teal-400">
        <input
          type="number" step="any" aria-label="道具旋转角度" value={draft ?? Number(value.toFixed(2))}
          className="h-7 w-24 bg-transparent px-2 text-right font-mono text-teal-200 outline-none"
          onFocus={event => {
            cancelled.current = false;
            event.currentTarget.select();
          }}
          onChange={event => setDraft(event.currentTarget.value)}
          onKeyDown={event => {
            event.stopPropagation();
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'Escape') cancelled.current = true;
            if (event.key === 'Enter' || event.key === 'Escape') event.currentTarget.blur();
          }}
          onBlur={event => {
            const next = event.currentTarget.valueAsNumber;
            if (!cancelled.current && draft !== null && Number.isFinite(next) && next !== value) commit(next);
            setDraft(null);
          }}
        />°
      </label>
      <button type="button" className={stepClass} onClick={() => commit(value + 90)}>+90°</button>
    </div>
  );
}

// 只在手机舞台横竖屏切换时重新取景，保留手动拖拽、缩放和选中后的镜头。
function FitStageCamera({ width, depth }: { width: number; depth: number }) {
  const camera = useThree(state => state.camera);
  const size = useThree(state => state.size);
  const landscape = size.width > size.height * 1.5;
  const aspect = React.useRef(1);
  aspect.current = size.width / Math.max(size.height, 1);
  React.useLayoutEffect(() => {
    // 50 度垂直视场，按近端台口宽度和舞台纵深取较远的机位。
    const distance = Math.max(7, depth * 1.2, width / Math.max(0.4, aspect.current) + depth * 0.32);
    camera.position.set(0, distance * 0.75, distance);
    camera.lookAt(0, 0, 0);
  }, [camera, width, depth, landscape]);
  return null;
}

interface Stage3DProps {
  fitToViewport?: boolean;
  performers: Performer[];
  modelAssets?: Record<string, ProjectModelAsset>;
  positions: Record<string, Position>;
  rotations?: Record<string, number>;
  selectedIds: string[];
  hiddenGroupIds?: string[];
  lockedPerformerIds?: string[];
  onSelect: (ids: string[]) => void;
  onPositionChange: (updates: { id: string; pos: Position }[]) => void;
  onUpdatePerformer: (id: string, updates: Partial<Performer>) => void;
  onRemovePerformer: (id: string) => void;
  stageConfig: StageConfig;
  mediaCache?: Record<string, string>;
  currentTime?: number;
  isPlaying?: boolean;
  gridScale?: number;
  snapToGrid?: boolean;
  showLabels?: boolean;
  showDirectionArrows?: boolean;
  readonly?: boolean;
  dragEnabled?: boolean;
  transformMode?: StageTransformMode;
  onTransformModeChange?: (mode: StageTransformMode) => void;
  onSnapToGridChange?: (enabled: boolean) => void;
  shortcutsEnabled?: boolean;
  onDragStart?: (ids: string[]) => void;
  onDragEnd?: (ids: string[], finalUpdates?: { id: string; pos: Position }[]) => void;
  onRotationStart?: (id: string) => void;
  onRotationChange?: (id: string, rotation: number) => void;
  onRotationEnd?: (id: string, rotation: number) => void;
  onResizeStart?: (id: string) => void;
  onResizeEnd?: (id: string, dimensions: { width: number; height: number; depth: number }) => void;
  onOpenPerformerEditor?: (id: string) => void;
  placementPreview?: { asset: ProjectModelAsset; width: number; height: number; depth: number } | null;
  onPlaceAsset?: (position: Position) => void;
  onCancelPlacement?: () => void;
}

const Stage3D: React.FC<Stage3DProps> = ({
  performers,
  modelAssets,
  positions,
  rotations = {},
  selectedIds,
  hiddenGroupIds,
  lockedPerformerIds = [],
  onSelect,
  onPositionChange,
  onUpdatePerformer,
  onRemovePerformer,
  stageConfig,
  mediaCache,
  currentTime = 0,
  isPlaying = false,
  gridScale = 1,
  snapToGrid = false,
  showLabels = true,
  showDirectionArrows = true,
  readonly = false,
  dragEnabled = false,
  transformMode = 'navigate',
  onTransformModeChange,
  onSnapToGridChange,
  shortcutsEnabled = true,
  fitToViewport = false,
  onDragStart,
  onDragEnd,
  onRotationStart,
  onRotationChange,
  onRotationEnd,
  onResizeStart,
  onResizeEnd,
  onOpenPerformerEditor,
  placementPreview = null,
  onPlaceAsset,
  onCancelPlacement,
}) => {
  const handleSelect = (id: string) => { onSelect(id === '' ? [] : [id]); };
  const totalWidth = getTotalStageWidth(stageConfig);
  const cameraDistance = Math.max(20, totalWidth * 0.85, stageConfig.depth * 1.35);
  const selectedPerformer = selectedIds.length === 1
    ? performers.find((performer) => performer.id === selectedIds[0])
    : undefined;
  const selectedIsLocked = selectedPerformer
    ? lockedPerformerIds.includes(selectedPerformer.id)
    : false;
  const editingDisabled = readonly || isPlaying || Boolean(placementPreview);
  const rotatingProp = transformMode === 'rotate' && !editingDisabled && !selectedIsLocked
    && selectedPerformer?.type === 'prop' && positions[selectedPerformer.id]
    && !(selectedPerformer.groupId && hiddenGroupIds?.includes(selectedPerformer.groupId))
    ? selectedPerformer : undefined;

  useEffect(() => {
    if (!shortcutsEnabled || !onTransformModeChange) return undefined;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || document.querySelector('[aria-modal="true"]')) return;
      const target = event.target;
      if (target instanceof HTMLElement) {
        const tagName = target.tagName.toLowerCase();
        if (target.isContentEditable || tagName === 'input' || tagName === 'textarea' || tagName === 'select') return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.repeat) return;
      const nextMode = STAGE_SHORTCUT_MODES[event.key.toLowerCase()];
      if (nextMode) {
        if (editingDisabled && nextMode !== 'navigate') return;
        event.preventDefault();
        onTransformModeChange(nextMode);
      } else if (event.key.toLowerCase() === 's' && !editingDisabled && onSnapToGridChange) {
        event.preventDefault();
        onSnapToGridChange(!snapToGrid);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [editingDisabled, onSnapToGridChange, onTransformModeChange, shortcutsEnabled, snapToGrid]);

  const transformHint = readonly || isPlaying
    ? '播放中：3D 编辑已锁定'
    : selectedIds.length > 1
      ? '请只选择一个道具进行变换'
      : !selectedPerformer
        ? '选择道具后可使用彩色控制轴'
        : selectedIsLocked
          ? `${selectedPerformer.name} 已锁定`
          : selectedPerformer.type !== 'prop'
            ? '演员可在“位移”模式直接拖动'
            : `${selectedPerformer.name} · ${transformMode === 'navigate' ? '观察视角' : transformMode === 'translate' ? '拖动模型或控制轴移动' : transformMode === 'rotate' ? '拖动圆环旋转' : '拖动方块缩放'}`;

  return (
    <div
      className="flex-1 bg-slate-950 relative"
      onContextMenu={(event) => {
        event.preventDefault();
        if (placementPreview) onCancelPlacement?.();
      }}
    >
      <Canvas
        key={`${totalWidth}-${stageConfig.depth}`}
        shadows
        camera={{ position: [0, cameraDistance * 0.75, cameraDistance], fov: 50 }}
        gl={{ antialias: true }}
      >
        {fitToViewport && <FitStageCamera width={totalWidth} depth={stageConfig.depth} />}
        <Scene3D
          performers={performers}
          modelAssets={modelAssets}
          positions={positions}
          rotations={rotations}
          selectedIds={selectedIds}
          onSelect={handleSelect}
          stageConfig={stageConfig}
          mediaCache={mediaCache}
          currentTime={currentTime}
          isPlaying={isPlaying}
          hiddenGroupIds={hiddenGroupIds}
          lockedPerformerIds={lockedPerformerIds}
          gridScale={gridScale}
          snapToGrid={snapToGrid}
          showLabels={showLabels}
          showDirectionArrows={showDirectionArrows}
          onPositionChange={onPositionChange}
          onDragStart={onDragStart}
          onDragEnd={onDragEnd}
          readonly={readonly || isPlaying}
          dragEnabled={dragEnabled}
          transformMode={transformMode}
          onRotationStart={onRotationStart}
          onRotationChange={onRotationChange}
          onRotationEnd={onRotationEnd}
          onResizeStart={onResizeStart}
          onResizeChange={(id, dimensions) => onUpdatePerformer(id, dimensions)}
          onResizeEnd={onResizeEnd}
          onOpenPerformerEditor={onOpenPerformerEditor}
          placementPreview={placementPreview}
          onPlaceAsset={onPlaceAsset}
          onCancelPlacement={onCancelPlacement}
        />
      </Canvas>
      {!placementPreview && onTransformModeChange && onSnapToGridChange && (
        <div
          className="pointer-events-auto absolute left-1/2 top-3 z-20 max-w-[calc(100%-1.5rem)] -translate-x-1/2 overflow-x-auto rounded-xl border border-slate-700 bg-slate-900/92 p-1.5 shadow-2xl backdrop-blur max-[1100px]:left-3 max-[1100px]:top-16 max-[1100px]:translate-x-0"
          onPointerDown={(event) => event.stopPropagation()}
        >
          <TransformModeToolbar
            mode={transformMode}
            onModeChange={onTransformModeChange}
            snap={snapToGrid}
            onSnapChange={onSnapToGridChange}
            editingDisabled={editingDisabled}
          />
          {rotatingProp && onRotationEnd ? (
            <RotationField
              key={rotatingProp.id}
              value={rotations[rotatingProp.id] ?? rotatingProp.rotation ?? 0}
              commit={angle => {
                onRotationStart?.(rotatingProp.id);
                onRotationEnd(rotatingProp.id, angle);
              }}
            />
          ) : (
            <div className="px-2 pb-1 pt-1.5 text-center text-[10px] text-slate-400">
              {transformHint}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default Stage3D;
