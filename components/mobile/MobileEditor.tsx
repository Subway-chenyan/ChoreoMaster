import React, { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Box,
  Magnet,
  Maximize,
  MoreHorizontal,
  PanelRightClose,
  PanelRightOpen,
  Music2,
  ClipboardPaste,
  Redo2,
  Film,
  Save,
  Share2,
  Undo2,
  X,
} from 'lucide-react';
import { Stage } from '../Stage';
import { MobileSheet } from './MobileSheet';
import { MobileActors } from './MobileActors';
import { MobileTimeline } from './MobileTimeline';
import { MobileFormation } from './MobileFormation';
import { MobileStageSettings, defaultView } from './MobileStageSettings';
import { MobileRenderBoundary } from './MobileRenderBoundary';
import { useRehearsalPlayback, type PlaybackRange } from '../../mobile/use-rehearsal-playback';
import { rehearsalTransitionPaths } from '../../mobile/rehearsal-display';
import { copySelection, currentClipboard, pasteSelection } from '../../mobile/clipboard';
import { onStage } from '../../mobile/choreography';
import { createChoreographyDocument } from '../../electron/project-document';
import { MobileSequence } from './MobileSequence';
import { MobileTools } from './MobileTools';
import { MobileSelectionBar } from './MobileSelectionBar';
import { useProjectEditor } from '../../mobile/use-project-editor';
import {
  createMobileDocument,
  duplicateFormation,
  initialPositions,
  moveActors,
  nudgeActors,
  removeActors,
  removeFormation,
} from '../../mobile/editor-model';
import { newId } from '../../mobile/project-store';
import { onAndroidBack, shareProjectFile } from '../../mobile/native';
import { writeProjectPackage, type PortableProject } from '../../mobile/project-package';
import { evaluateSceneStateAtTime, findEditableFrameAtTime, getSortedFrames } from '../../utils/transitions';
import { getEffectivelyLockedPerformerIds } from '../../utils/performer-locking';
import type { Frame, Position, ProjectDocument } from '../../types';

const MobileStage3D = lazy(() => import('./MobileStage3D'));
const MobileModels = lazy(() => import('./MobileModels'));
const MobileVideo = lazy(() => import('./MobileVideo'));
type Sheet =
  | 'actors'
  | 'formation'
  | 'stage'
  | 'project'
  | 'delete-actors'
  | 'delete-frame'
  | 'timeline'
  | 'layout'
  | 'transition'
  | 'models'
  | 'video'
  | 'reset'
  | null;

export default function MobileEditor({
  id,
  initial,
  onExit,
}: {
  id: string;
  initial: PortableProject;
  onExit: () => void;
}) {
  const editor = useProjectEditor(id, initial);
  const doc = editor.document;
  const [selectedFrameId, setSelectedFrameId] = useState(doc.frames[0]?.id ?? '');
  const [selected, setSelected] = useState<string[]>([]);
  const [sheet, setSheet] = useState<Sheet>(null);
  const [mode, setMode] = useState<'select' | 'multi' | 'pan'>('select');
  const [sequenceCollapsed, setSequenceCollapsed] = useState(false);
  const [nudgeStep, setNudgeStep] = useState(0.1);
  const [view, setView] = useState(defaultView);
  const { snap, labels, arrows, grid } = view;
  const [three, setThree] = useState(false);
  const [rate, setRate] = useState(1);
  const [range, setRange] = useState<PlaybackRange>();
  const [looping, setLooping] = useState(false);
  const [resetView, setResetView] = useState(0);
  const [preview, setPreview] = useState<Record<string, Position> | null>(null);
  const [message, setMessage] = useState(initial.warnings.join('\n'));
  const [busy, setBusy] = useState(false);
  const [mediaUrls, setMediaUrls] = useState<Record<string, string>>({});
  const musicInput = useRef<HTMLInputElement>(null);
  const mounted = useRef(true);
  const sorted = useMemo(() => getSortedFrames(doc.frames), [doc.frames]);
  const music = doc.musicAsset ? editor.assets[doc.musicAsset] : undefined;
  const length = Math.max(
    1000,
    ...sorted.map((f) => f.startTime + f.duration),
    ...(doc.audioMarkers ?? []).map((m) => m.timeMs)
  );
  const activeLoop = looping && range && range.end > range.start ? range : undefined;
  const playback = useRehearsalPlayback(music, length, rate, activeLoop, sorted[0]?.startTime ?? 0);
  const { time, playing, duration, seek, pause } = playback;
  const interval = range ?? { start: 0, end: Math.round(duration) };
  useEffect(() => {
    if (playback.error) setMessage(playback.error);
  }, [playback.error]);
  useEffect(() => {
    if (range && range.end > Math.round(duration)) {
      setRange(undefined);
      setLooping(false);
    }
  }, [duration, range]);
  const frame =
    sorted.find((item) => item.id === selectedFrameId) ??
    sorted.filter((item) => item.startTime <= time).at(-1) ??
    sorted[0];
  const locked = useMemo(
    () => [...getEffectivelyLockedPerformerIds(doc.performers, doc.performerGroups)],
    [doc.performers, doc.performerGroups]
  );
  const previewing = playing || Math.abs(time - (frame?.startTime ?? 0)) > 1;
  const displayFrame = previewing ? findEditableFrameAtTime(time, sorted) ?? frame : frame;
  const displayFrameIndex = sorted.findIndex((item) => item.id === displayFrame?.id);
  const visibleSelection = frame
    ? onStage(doc, frame)
        .filter((actor) => selected.includes(actor.id))
        .map((p) => p.id)
    : [];
  const scene = useMemo(
    () => evaluateSceneStateAtTime(time, doc.frames, doc.performers, doc.transitions ?? []),
    [time, doc.frames, doc.performers, doc.transitions]
  );
  const commit = (next: ProjectDocument) => editor.dispatch({ type: 'commit', document: next });
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    const urls = Object.fromEntries(
      Object.entries(editor.assets).map(([path, blob]) => [path, URL.createObjectURL(blob)])
    );
    setMediaUrls(urls);
    return () => Object.values(urls).forEach((url) => URL.revokeObjectURL(url));
  }, [editor.assets]);
  // 只在渲染副本中添加素材 URL，导出和历史记录始终保留相对路径。
  const runtimeModels = useMemo(() => {
    const walk = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(walk);
      if (!value || typeof value !== 'object') return value;
      const record = value as Record<string, unknown>;
      return {
        ...Object.fromEntries(
          Object.entries(record)
            .filter(([key]) => key !== 'runtimeUrl')
            .map(([key, child]) => [key, walk(child)])
        ),
        ...(typeof record.assetPath === 'string' ? { runtimeUrl: mediaUrls[record.assetPath] } : {}),
      };
    };
    return walk(doc.modelAssets) as typeof doc.modelAssets;
  }, [doc.modelAssets, mediaUrls]);
  const selectFrame = (next: Frame) => {
    setPreview(null);
    setSelectedFrameId(next.id);
    seek(next.startTime);
  };
  const openSheet = (next: Sheet) => {
    pause();
    setPreview(null);
    if (next !== 'timeline' && next !== 'project' && next !== 'video' && previewing) {
      if (displayFrame) selectFrame(displayFrame);
    }
    setSheet(next);
  };
  const run = async (operation: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await operation();
    } catch (error) {
      if (mounted.current) setMessage(error instanceof Error ? error.message : '操作失败，请重试');
    } finally {
      if (mounted.current) setBusy(false);
    }
  };
  const leave = async () => {
    pause();
    await editor.flush();
    onExit();
  };
  const backAction = useRef(() => undefined as void);
  backAction.current = () => {
    if (busy) return;
    if (sheet === 'models' && document.querySelector('[data-mobile-model]')) {
      document.querySelector<HTMLButtonElement>('[data-mobile-model] header button')?.click();
    } else if (sheet) setSheet(null);
    else if (visibleSelection.length) setSelected([]);
    else void run(leave);
  };
  useEffect(() => {
    let disposed = false;
    let remove: (() => void) | undefined;
    void onAndroidBack(() => backAction.current()).then((cleanup) => {
      if (disposed) cleanup();
      else remove = cleanup;
    });
    return () => {
      disposed = true;
      remove?.();
    };
  }, []);
  // 增删、调时、撤销时跟随原编辑目标；单纯拖动播放头不改变编辑状态。
  useEffect(() => {
    if (!frame) return;
    setSelectedFrameId(frame.id);
    seek(frame.startTime);
  }, [frame?.id, frame?.startTime]);
  const finishDrag = (_ids: string[], updates?: { id: string; pos: Position }[]) => {
    setPreview(null);
    if (
      !frame ||
      !updates ||
      !updates.some(
        ({ id: actorId, pos }) =>
          Math.abs(pos.x - (frame.positions[actorId]?.x ?? pos.x)) > 0.001 ||
          Math.abs(pos.y - (frame.positions[actorId]?.y ?? pos.y)) > 0.001 ||
          Math.abs((pos.z ?? 0) - (frame.positions[actorId]?.z ?? 0)) > 0.001
      )
    )
      return;
    commit(moveActors(doc, frame.id, updates));
  };
  const undo = (type: 'undo' | 'redo') => {
    pause();
    setPreview(null);
    editor.dispatch({ type });
  };
  const copy = (ids?: string[], duplicate = false) => {
    if (!frame) return;
    const clip = copySelection(id, doc, editor.assets, frame, ids);
    if (duplicate) return paste(clip);
    setMessage('已复制。在此项目或另一项目的「项目与分享」中粘贴。');
    setSheet(null);
  };
  const paste = (clip = currentClipboard()) => {
    if (!frame || !clip) return;
    const result = pasteSelection(id, doc, displayFrame ?? frame, editor.assets, clip);
    editor.setAssets(result.assets);
    commit(result.document);
    setSelected(result.selected);
    selectFrame(result.frame);
    setSheet(null);
  };
  const chooseMusic = (file?: File) =>
    run(async () => {
      if (!file) return;
      if (file.size > 40 * 1024 * 1024) throw new Error('音乐文件不能超过 40 MB');
      const path = `assets/audio/${newId()}-${file.name.replace(/[^\p{L}\p{N}._-]/gu, '_')}`;
      editor.setAssets({ ...editor.assets, [path]: file });
      commit({ ...doc, musicAsset: path, musicName: file.name });
      pause();
      setRange(undefined);
      setLooping(false);
      setMessage('音乐已添加，完整项目包会一起保存音乐。');
    });
  const exportProject = () =>
    run(async () => {
      pause();
      await editor.flush();
      const file = await writeProjectPackage(doc, editor.exportAssets);
      await shareProjectFile(file, doc.name);
      setMessage('已交给系统分享或下载。请在接收端确认文件保存完成。');
    });
  return (
    <main
      className={`mobile-app mobile-editor ${sequenceCollapsed ? 'mobile-editor--sequence-collapsed' : ''}`}
    >
      <header className="mobile-editor__header">
        <button
          className="mobile-icon"
          aria-label="返回项目库"
          disabled={busy}
          onClick={() => void run(leave)}
        >
          <ArrowLeft size={22} />
        </button>
        <button className="mobile-editor__title" onClick={() => openSheet('project')}>
          <strong>{doc.name}</strong>
          <small className={editor.saveStatus === 'error' ? 'mobile-save-error' : ''}>
            {editor.saveStatus === 'saving'
              ? '正在保存…'
              : editor.saveStatus === 'error'
              ? '保存失败，点击重试'
              : '已保存在本机'}{' '}
            <span>⌄</span>
          </small>
        </button>
        <button
          className="mobile-icon"
          aria-label="撤销"
          disabled={!editor.history.past.length || playing}
          onClick={() => undo('undo')}
        >
          <Undo2 size={20} />
        </button>
        <button
          className="mobile-icon"
          aria-label="重做"
          disabled={!editor.history.future.length || playing}
          onClick={() => undo('redo')}
        >
          <Redo2 size={20} />
        </button>
        <button
          className="mobile-icon mobile-landscape-only"
          aria-label={sequenceCollapsed ? '展开队形栏' : '收起队形栏'}
          aria-expanded={!sequenceCollapsed}
          aria-controls="mobile-sequence"
          onClick={() => setSequenceCollapsed((value) => !value)}
        >
          {sequenceCollapsed ? <PanelRightOpen size={21} /> : <PanelRightClose size={21} />}
        </button>
        <button
          className={'mobile-icon mobile-view-button' + (three ? ' active' : '')}
          aria-label={three ? '切换到 2D 舞台' : '切换到 3D 舞台'}
          aria-pressed={three}
          onClick={() => {
            setThree(!three);
            setMode('select');
            setPreview(null);
          }}
        >
          <Box size={16} />
          {three ? '2D' : '3D'}
        </button>
        <button className="mobile-icon" aria-label="项目与分享" onClick={() => openSheet('project')}>
          <MoreHorizontal size={22} />
        </button>
      </header>
      {editor.saveStatus === 'error' && (
        <button className="mobile-error" onClick={() => void run(editor.flush)}>
          本机保存失败：{editor.saveError}。点击重试；暂时不要关闭应用。
        </button>
      )}
      <div className="mobile-editor__workspace">
        <section className="mobile-editor__stage" aria-label="舞台编辑区域">
          <div className="mobile-stage-heading">
            <div>
              <span className="mobile-eyebrow">
                {previewing ? '排练预览 · 点选队形继续编辑' : '正在编辑'}
              </span>
              <strong>
                {displayFrame?.name ?? '空舞台'}{' '}
                <small>
                  {displayFrameIndex + 1} / {sorted.length}
                </small>
              </strong>
            </div>
            <div className="mobile-stage-heading__actions">
              {previewing && displayFrame && (
                <button className="mobile-return-edit" onClick={() => selectFrame(displayFrame)}>
                  编辑当前队形
                </button>
              )}
              <button
                className={`mobile-icon ${snap ? 'active' : ''}`}
                aria-label="吸附到网格"
                aria-pressed={snap}
                title={snap ? '关闭网格吸附' : '开启网格吸附'}
                onClick={() => setView({ ...view, snap: !snap })}
              >
                <Magnet size={19} />
              </button>
              <button
                className="mobile-icon"
                aria-label="重置舞台视角"
                onClick={() => setResetView((value) => value + 1)}
              >
                <Maximize size={20} />
              </button>
            </div>
          </div>
          {frame && three ? (
            <MobileRenderBoundary onExit={() => setThree(false)}>
              <Suspense fallback={<p className="mobile-empty">正在加载 3D 舞台…</p>}>
                <MobileStage3D
                  key={resetView}
                  doc={doc}
                  frame={frame}
                  commit={commit}
                  stageConfig={doc.stageConfig}
                  performers={doc.performers}
                  modelAssets={runtimeModels}
                  mediaCache={mediaUrls}
                  currentTime={time}
                  isPlaying={playing}
                  readonly={previewing}
                  gridScale={grid}
                  snapToGrid={snap}
                  showDirectionArrows={arrows}
                  showLabels={labels}
                  positions={previewing ? scene.positions : preview ?? frame.positions}
                  rotations={previewing ? scene.rotations : frame.rotations}
                  hiddenGroupIds={previewing ? scene.hiddenGroupIds : frame.hiddenGroupIds}
                  lockedPerformerIds={locked}
                  selectedIds={selected}
                  onSelect={(ids) => {
                    const first = ids[0];
                    setSelected(
                      mode === 'multi' && first
                        ? selected.includes(first)
                          ? selected.filter((item) => item !== first)
                          : [...selected, first]
                        : ids
                    );
                  }}
                  onPositionChange={(updates) =>
                    setPreview({
                      ...frame.positions,
                      ...Object.fromEntries(
                        updates.map((item) => [item.id, { ...frame.positions[item.id], ...item.pos }])
                      ),
                    })
                  }
                  onDragEnd={finishDrag}
                  onOpenPerformerEditor={(id) => {
                    setSelected([id]);
                    openSheet('actors');
                  }}
                />
              </Suspense>
            </MobileRenderBoundary>
          ) : frame ? (
            <Stage
              touchMode={mode}
              viewResetKey={resetView}
              performers={doc.performers}
              performerGroups={doc.performerGroups}
              lockedPerformerIds={locked}
              hiddenGroupIds={previewing ? scene.hiddenGroupIds : frame.hiddenGroupIds}
              positions={previewing ? scene.positions : preview ?? frame.positions}
              rotations={previewing ? scene.rotations : frame.rotations}
              selectedPerformerIds={selected}
              onSelectionChange={setSelected}
              onPositionChange={(updates) =>
                setPreview({
                  ...frame.positions,
                  ...Object.fromEntries(
                    updates.map(({ id: actorId, pos }) => [actorId, { ...frame.positions[actorId], ...pos }])
                  ),
                })
              }
              onDragEnd={finishDrag}
              onDragCancel={() => setPreview(null)}
              stageConfig={doc.stageConfig}
              readonly={previewing}
              showLabels={labels}
              showDirectionArrows={arrows}
              performerDisplayScale={view.scale}
              transitionPaths={
                previewing
                  ? rehearsalTransitionPaths(time, sorted, doc.performers, doc.transitions ?? [], selected[0])
                  : []
              }
              gridScale={grid}
              snapToGrid={snap}
              mediaCache={mediaUrls}
              modelAssets={runtimeModels}
              onPerformerContextMenu={(actorId) => {
                setSelected([actorId]);
                openSheet('actors');
              }}
            />
          ) : (
            <div className="mobile-empty">
              <p>这个项目没有队形。</p>
              <button
                className="mobile-primary"
                onClick={() => {
                  const next: Frame = {
                    id: newId(),
                    name: '开场',
                    startTime: 0,
                    duration: 4000,
                    positions: initialPositions(doc.performers),
                  };
                  commit({ ...doc, frames: [next] });
                  setSelectedFrameId(next.id);
                }}
              >
                创建队形
              </button>
            </div>
          )}
          {visibleSelection.length > 0 && !previewing ? (
            <MobileSelectionBar
              count={visibleSelection.length}
              movable={visibleSelection.some((actorId) => !locked.includes(actorId))}
              mode={mode}
              step={nudgeStep}
              onStep={() => setNudgeStep((value) => (value === 0.1 ? 0.5 : value === 0.5 ? 1 : 0.1))}
              onClear={() => setSelected([])}
              onEdit={() => openSheet('actors')}
              onMove={() => setMode('select')}
              onNudge={(x, y) => {
                if (frame) commit(nudgeActors(doc, frame.id, visibleSelection, x, y));
              }}
            />
          ) : (
            <div className="mobile-stage-caption">
              <span>
                {selected.length
                  ? `已选 ${selected.length} 人`
                  : `${doc.stageConfig.width} × ${doc.stageConfig.depth} m · ${doc.performers.length} 位演员`}
              </span>
              <span>{snap ? '吸附已开' : '自由移动'}</span>
            </div>
          )}
          <p className="mobile-gesture-hint">
            {three
              ? '单指旋转视角 · 双指缩放 · 选择道具可旋转或缩放'
              : mode === 'pan'
              ? '单指平移视角 · 双指缩放'
              : mode === 'multi'
              ? '点选多位演员，再切回移动整体拖动'
              : '拖动演员调整站位 · 双指缩放 / 平移'}
          </p>
        </section>
        <MobileSequence
          document={doc}
          frames={sorted}
          frameIndex={displayFrameIndex}
          playing={playing}
          previewing={previewing}
          time={time}
          duration={duration}
          collapsed={sequenceCollapsed}
          onSelect={selectFrame}
          rate={rate}
          looping={Boolean(activeLoop)}
          onTimeline={() => openSheet('timeline')}
          onLayout={() => openSheet('layout')}
          onTransition={() => openSheet('transition')}
          onPlay={() => {
            setPreview(null);
            void playback.toggle();
          }}
          onMusic={() => musicInput.current?.click()}
          onMarker={() => {
            const markers = doc.audioMarkers ?? [];
            const marker = {
              id: newId(),
              label: '标记 ' + (markers.length + 1),
              timeMs: Math.round(time),
              color: '#fbbf24',
            };
            commit({ ...doc, audioMarkers: [...markers, marker].sort((a, b) => a.timeMs - b.timeMs) });
          }}
          onSeek={seek}
          onEdit={() => {
            if (displayFrame) {
              selectFrame(displayFrame);
              setSheet('formation');
            }
          }}
          onDuplicate={() => {
            if (!frame) return;
            const nextId = newId();
            const next = duplicateFormation(doc, frame.id, nextId);
            commit(next);
            const added = next.frames.find((item) => item.id === nextId);
            if (added) selectFrame(added);
          }}
        />
      </div>
      <MobileTools
        three={three}
        onModels={() => openSheet('models')}
        onTimeline={() => openSheet('timeline')}
        onLayout={() => openSheet('layout')}
        mode={mode}
        onMode={setMode}
        onActors={() => openSheet('actors')}
        onStage={() => openSheet('stage')}
      />
      <input
        ref={musicInput}
        className="sr-only"
        type="file"
        accept="audio/*"
        aria-label="选择音乐文件"
        onChange={(event) => {
          void chooseMusic(event.target.files?.[0]);
          event.target.value = '';
        }}
      />
      <audio
        ref={playback.audio}
        src={playback.source || undefined}
        onLoadedMetadata={playback.loaded}
        onError={() => {
          if (playback.source) playback.failed();
        }}
      />
      {message && (
        <div className="mobile-notice" role="status">
          <span>{message}</span>
          <button className="mobile-icon" aria-label="关闭提示" onClick={() => setMessage('')}>
            <X size={18} />
          </button>
        </div>
      )}
      {sheet === 'actors' && (
        <MobileSheet title="演员与选择" onClose={() => setSheet(null)}>
          <MobileActors
            doc={doc}
            frame={frame}
            locked={locked}
            selected={selected}
            select={setSelected}
            commit={commit}
            onClose={() => setSheet(null)}
            onCopy={(duplicate) => copy(selected, duplicate)}
            onModels={() => setSheet('models')}
            onDelete={() => setSheet('delete-actors')}
          />
        </MobileSheet>
      )}
      {sheet === 'timeline' && (
        <MobileSheet title="时间轴与音乐标记" onClose={() => setSheet(null)}>
          <MobileTimeline
            doc={doc}
            frames={sorted}
            music={music}
            time={time}
            duration={duration}
            rate={rate}
            setRate={setRate}
            range={interval}
            setRange={(value) => {
              setRange(value);
              if (value.end <= value.start) setLooping(false);
            }}
            looping={looping}
            setLooping={(value) => {
              setRange(interval);
              setLooping(value);
            }}
            commit={commit}
            seek={seek}
            onEdit={(f) => {
              selectFrame(f);
              setSheet('formation');
            }}
            onPlay={() => {
              setSheet(null);
              void playback.playFrom(looping ? interval.start : time >= duration - 10 ? 0 : time);
            }}
          />
        </MobileSheet>
      )}
      {(sheet === 'formation' || sheet === 'layout' || sheet === 'transition') && frame && (
        <MobileSheet title="队形设置" onClose={() => setSheet(null)}>
          <MobileFormation
            doc={doc}
            frame={frame}
            sorted={sorted}
            selected={selected}
            commit={commit}
            onAdd={() => {
              const nextId = newId();
              const next = duplicateFormation(doc, frame.id, nextId);
              const added = next.frames.find((item) => item.id === nextId);
              if (!added) return;
              added.notes = '';
              added.name = '队形 ' + next.frames.length;
              commit(next);
              selectFrame(added);
              setSheet(null);
            }}
            initialTab={sheet === 'layout' ? '排布' : sheet === 'transition' ? '转场' : '队形'}
            onClose={() => setSheet(null)}
            onDelete={() => setSheet('delete-frame')}
            onCopy={() => copy()}
            onSelect={setSelected}
          />
        </MobileSheet>
      )}
      {sheet === 'stage' && (
        <MobileSheet title="舞台设置" onClose={() => setSheet(null)}>
          <MobileStageSettings
            stage={doc.stageConfig}
            view={view}
            setView={setView}
            save={(patch, assets) => {
              if (assets) editor.setAssets({ ...editor.assets, ...assets });
              commit({ ...doc, stageConfig: { ...doc.stageConfig, ...patch } });
            }}
            reset={() => {
              setResetView((value) => value + 1);
              setSheet(null);
            }}
          />
        </MobileSheet>
      )}
      {sheet === 'models' && (
        <MobileRenderBoundary onExit={() => setSheet(null)}>
          <Suspense fallback={<p>正在加载模型库…</p>}>
            <MobileModels
              assets={editor.assets}
              doc={doc}
              frame={frame}
              models={runtimeModels}
              close={() => setSheet(null)}
              save={(next, assets, actorId) => {
                if (assets) editor.setAssets({ ...editor.assets, ...assets });
                commit(next);
                if (actorId) {
                  setSelected([actorId]);
                  setSheet(null);
                }
              }}
            />
          </Suspense>
        </MobileRenderBoundary>
      )}
      {sheet === 'video' && (
        <MobileSheet
          title="导出排练视频"
          onClose={() => {
            if (!busy) setSheet(null);
          }}
        >
          <Suspense fallback={<p>正在加载导出设置…</p>}>
            <MobileVideo
              doc={doc}
              models={runtimeModels}
              media={mediaUrls}
              music={music}
              view={view}
              range={interval}
              setRange={setRange}
              duration={duration}
              busy={busy}
              run={run}
            />
          </Suspense>
        </MobileSheet>
      )}
      {sheet === 'project' && (
        <MobileSheet
          title="项目与分享"
          onClose={() => {
            if (!busy) setSheet(null);
          }}
        >
          <div className="mobile-form">
            <label>
              项目名称
              <input
                value={doc.name}
                maxLength={80}
                onChange={(e) => commit({ ...doc, name: e.target.value })}
              />
            </label>
            <div className="mobile-project-status">
              <Save size={18} />
              <div>
                <strong>
                  {editor.saveStatus === 'saved'
                    ? '已保存在本机'
                    : editor.saveStatus === 'saving'
                    ? '正在保存'
                    : '保存遇到问题'}
                </strong>
                <p>编辑后自动保存，导出项目包可备份到电脑。</p>
              </div>
            </div>
            <button className="mobile-primary" disabled={busy} onClick={() => void exportProject()}>
              <Share2 size={18} /> {busy ? '正在处理…' : '分享完整项目包'}
            </button>
            <button className="mobile-secondary" disabled={busy || !frame} onClick={() => setSheet('video')}>
              <Film size={18} />
              导出排练视频
            </button>
            <button
              className="mobile-secondary"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const json = JSON.stringify(createChoreographyDocument(doc), null, 2);
                  await shareProjectFile(new Blob([json], { type: 'application/json' }), doc.name, 'json');
                })
              }
            >
              导出编排 JSON（不含素材）
            </button>
            {currentClipboard() && (
              <button className="mobile-secondary" disabled={!frame} onClick={() => paste()}>
                <ClipboardPaste size={18} />
                粘贴{currentClipboard()?.payload.kind === 'formation' ? '队形' : '演员或道具'}
              </button>
            )}
            <button className="mobile-secondary" onClick={() => openSheet('models')}>
              3D 模型库
            </button>
            {doc.musicAsset && (
              <button
                className="mobile-secondary"
                onClick={() => commit({ ...doc, musicName: null, musicAsset: null })}
              >
                移除音乐
              </button>
            )}
            <button className="mobile-secondary" disabled={busy} onClick={() => musicInput.current?.click()}>
              <Music2 size={18} /> {doc.musicName ? `更换音乐 · ${doc.musicName}` : '导入排练音乐'}
            </button>
            <button className="mobile-secondary" disabled={busy} onClick={() => void run(editor.flush)}>
              <Save size={18} /> 立即保存 / 重试
            </button>
            <button
              className="mobile-secondary"
              disabled={busy}
              onClick={() => editor.setRecovery({ savedAt: Date.now(), document: doc })}
            >
              {editor.recovery ? '更新恢复点' : '保存恢复点'}
            </button>
            {editor.recovery && (
              <button
                className="mobile-secondary"
                disabled={busy}
                onClick={() => {
                  const recovery = editor.recovery;
                  if (!recovery) return;
                  commit(recovery.document);
                  setSelected([]);
                  setSheet(null);
                }}
              >
                恢复至 {new Date(editor.recovery.savedAt).toLocaleString('zh-CN')}（可撤销）
              </button>
            )}
            <button className="mobile-danger" onClick={() => setSheet('reset')}>
              重置编排
            </button>
            <p className="mobile-muted">
              电脑端选择“导入完整项目包”打开导出的
              .zip。每次导入创建新项目，不覆盖已有版本。当前采用文件互传，不是云端自动同步。
            </p>
          </div>
        </MobileSheet>
      )}
      {sheet === 'reset' && (
        <MobileSheet title="重置当前编排？" onClose={() => setSheet(null)}>
          <p>演员、道具、队形与音乐将清空。可先保存独立副本，已有恢复点保持不变。</p>
          <div className="mobile-button-row">
            <button className="mobile-secondary" onClick={() => setSheet(null)}>
              取消
            </button>
            <button
              className="mobile-danger"
              onClick={() => {
                commit(createMobileDocument(doc.name, newId));
                setSelected([]);
                setRange(undefined);
                setLooping(false);
                setSheet(null);
              }}
            >
              确认重置
            </button>
          </div>
        </MobileSheet>
      )}
      {(sheet === 'delete-actors' || sheet === 'delete-frame') && (
        <MobileSheet
          title={sheet === 'delete-frame' ? '删除这个队形？' : '删除所选演员？'}
          onClose={() => setSheet(null)}
        >
          <p>
            {sheet === 'delete-frame'
              ? '此队形及相连转场将被移除，其他队形的开始时间保持不变。'
              : '所选未锁定演员将从全部队形中移除。'}
            操作后可以撤销。
          </p>
          <div className="mobile-button-row">
            <button className="mobile-secondary" onClick={() => setSheet(null)}>
              取消
            </button>
            <button
              className="mobile-danger"
              onClick={() => {
                if (sheet === 'delete-frame' && frame) commit(removeFormation(doc, frame.id));
                else {
                  commit(removeActors(doc, selected));
                  setSelected([]);
                }
                setSheet(null);
              }}
            >
              确认删除
            </button>
          </div>
        </MobileSheet>
      )}
    </main>
  );
}
