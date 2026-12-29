import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Canvas } from '@react-three/fiber';
import { Circle, Cone, Copy, Cuboid, Cylinder, Focus, Maximize, Pentagon, Redo2, RotateCcw, Save, Trash2, Undo2, X } from 'lucide-react';
import type * as THREE from 'three';
import type { ModelPart, ModelPrimitiveKind, ParametricAssetSaveInput, ParametricModelRecipe, ProjectModelAsset } from '../../types';
import { MAX_PARAMETRIC_MODEL_PARTS, isSimplePolygon } from '../../types';
import { calculateParametricModelMetadata, createParametricModel, disposeModelObject } from '../../utils/model-runtime';
import {
  changeParent, groundPart, insertPart, modelTree, recordModelEdit, removePart, stepModelHistory, xyz,
  type ModelDraft, type ModelHistory,
} from '../../utils/modeler';
import { renderModelPreviewImages } from '../../utils/model-thumbnail';
import TransformModeToolbar, { type ObjectTransformMode } from '../three/TransformModeToolbar';
import ModelPreview, { type ModelView } from './ModelPreview';
import ModelInspector from './ModelInspector';
import ContourEditor from './ContourEditor';

const shapes = {
  box: { label: '盒体', icon: Cuboid },
  cylinder: { label: '圆柱', icon: Cylinder },
  sphere: { label: '球体', icon: Circle },
  cone: { label: '圆锥', icon: Cone },
  extrusion: { label: '多边形挤出', icon: Pentagon },
};
const button = 'rounded-md p-2 text-slate-300 hover:bg-slate-700 hover:text-white disabled:pointer-events-none disabled:opacity-30';

interface ModelerWorkspaceProps {
  asset?: ProjectModelAsset | null;
  onClose: () => void;
  saveLocal?: (input: ParametricAssetSaveInput) => Promise<ProjectModelAsset>;
  onSaved: (asset: ProjectModelAsset) => void;
}

function createPart(kind: ModelPrimitiveKind, index: number): ModelPart {
  const id = `part-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const common = {
    id,
    name: `${shapes[kind].label} ${index + 1}`,
    position: { x: 0, y: 0.5, z: 0 },
    rotation: { x: 0, y: 0, z: 0 },
    scale: { x: 1, y: 1, z: 1 },
    material: { color: '#94a3b8' },
  };
  if (kind === 'box') return { ...common, geometry: { kind, width: 1, height: 1, depth: 1 } };
  if (kind === 'cylinder') return { ...common, geometry: { kind, radius: 0.5, height: 1, segments: 32 } };
  if (kind === 'sphere') return { ...common, geometry: { kind, radius: 0.5, segments: 32 } };
  if (kind === 'cone') return { ...common, geometry: { kind, radius: 0.5, height: 1, segments: 32 } };
  return {
    ...common,
    geometry: {
      kind,
      height: 1,
      points: [{ x: -0.5, y: -0.5 }, { x: 0.5, y: -0.5 }, { x: 0.5, y: 0.5 }, { x: -0.5, y: 0.5 }],
    },
  };
}

function createInitialRecipe(asset?: ProjectModelAsset | null): ParametricModelRecipe {
  if (asset?.payload.kind === 'parametric') {
    return structuredClone(asset.payload.recipe);
  }
  return { schemaVersion: 1, origin: { x: 0, y: 0, z: 0 }, parts: [createPart('box', 0)] };
}

function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tagName = target.tagName.toLowerCase();
  return target.isContentEditable || tagName === 'input' || tagName === 'textarea' || tagName === 'select';
}

const ModelerWorkspace: React.FC<ModelerWorkspaceProps> = ({ asset, onClose, onSaved, saveLocal }) => {
  const [initial] = useState<ModelDraft>(() => ({
    recipe: createInitialRecipe(asset),
    name: asset?.name ?? '新建模型',
    tags: (asset?.tags ?? ['道具']).join('、'),
    usage: asset?.defaultUsage ?? 'prop',
  }));
  const [history, setHistory] = useState<ModelHistory>(() => ({
    past: [], present: { draft: initial, selectedId: initial.recipe.parts[0]?.id ?? null }, future: [],
  }));
  const { draft, selectedId } = history.present;
  const { recipe, name, tags, usage } = draft;
  const [mode, setMode] = useState<ObjectTransformMode>('translate');
  const [snap, setSnap] = useState(true);
  const [saving, setSaving] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showLeaveGuard, setShowLeaveGuard] = useState(false);
  const [editingContour, setEditingContour] = useState(false);
  const [tab, setTab] = useState<'part' | 'asset'>('part');
  const [viewRequest, setViewRequest] = useState<{ view: ModelView }>({ view: 'home' });
  const activeRow = useRef<HTMLButtonElement>(null);
  const editGroup = useRef(0);
  const selected = recipe.parts.find(part => part.id === selectedId) ?? null;
  const rows = useMemo(() => modelTree(recipe.parts), [recipe.parts]);
  const atLimit = recipe.parts.length >= MAX_PARAMETRIC_MODEL_PARTS;
  const blocked = saving || showLeaveGuard || editingContour;

  useEffect(() => { activeRow.current?.scrollIntoView({ block: 'nearest' }); }, [selectedId]);

  const select = useCallback((id: string | null) => {
    setHistory(h => ({ ...h, present: { ...h.present, selectedId: id }, editGroup: undefined }));
    setTab('part');
  }, []);

  function edit(changes: Partial<ModelDraft>, nextId = selectedId, grouped = false) {
    setError(null);
    const group = grouped ? editGroup.current : undefined;
    setHistory(h => recordModelEdit(h, { draft: { ...h.present.draft, ...changes }, selectedId: nextId }, group));
  }

  function editRecipe(build: () => ParametricModelRecipe, nextId = selectedId) {
    try {
      const next = build();
      if (next === recipe) return;
      edit({ recipe: next }, nextId);
      setTab('part');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '部件更新失败');
    }
  }

  function updatePart(changes: Partial<ModelPart>, grouped = false) {
    if (!selected) return;
    const parts = recipe.parts.map(part => part.id === selected.id ? { ...part, ...changes } : part);
    edit({ recipe: { ...recipe, parts } }, selected.id, grouped);
  }

  function addPart(kind: ModelPrimitiveKind, source?: ModelPart) {
    if (atLimit) return;
    const fresh = createPart(kind, recipe.parts.length);
    const part = source ? { ...source, id: fresh.id, name: `${source.name} 副本` } : fresh;
    editRecipe(() => insertPart(recipe, part, Boolean(source)), part.id);
    setViewRequest({ view: 'all' });
  }

  function removeSelected() {
    if (!selected) return;
    const index = rows.findIndex(row => row.part.id === selected.id);
    const nextId = rows[index + 1]?.part.id ?? rows[index - 1]?.part.id ?? null;
    editRecipe(() => removePart(recipe, selected.id), nextId);
  }

  function step(direction: 'undo' | 'redo') {
    setHistory(h => stepModelHistory(h, direction));
    setError(null);
    setTab('part');
  }

  function transform(id: string, object: THREE.Object3D) {
    if (selected?.id !== id) return;
    for (const axis of ['x', 'y', 'z'] as const) {
      if (object.scale[axis] === 0) object.scale[axis] = selected.scale[axis] || 1;
    }
    const values = { position: xyz(object.position), rotation: xyz(object.rotation), scale: xyz(object.scale) };
    const changed = (['position', 'rotation', 'scale'] as const).some(field =>
      (['x', 'y', 'z'] as const).some(axis => Math.abs(values[field][axis] - selected[field][axis]) > 1e-9));
    if (changed) updatePart(values);
  }

  function loadTexture(file: File) {
    if (!selected) return;
    const reader = new FileReader();
    setSaving(true);
    reader.onload = () => updatePart({ material: { ...selected.material, baseColorTexture: {
      assetPath: `textures/${selected.id}`, fileName: file.name, runtimeUrl: String(reader.result),
    } } });
    reader.onerror = () => setError('读取底图失败，请重新选择图片。');
    reader.onloadend = () => setSaving(false);
    reader.readAsDataURL(file);
  }

  function requestClose() {
    if (saving || dragging) return;
    if (draft !== initial) setShowLeaveGuard(true);
    else onClose();
  }

  const save = async () => {
    if (saving || dragging || editingContour || showLeaveGuard) return;
    if (!name.trim()) {
      setError('请填写模型名称');
      return;
    }
    if (!saveLocal && !window.electronAPI?.isElectron) {
      setError('本地 3D 资产库仅桌面端可用');
      return;
    }
    if (recipe.parts.length === 0) {
      setError('模型至少需要一个部件');
      return;
    }
    const invalidExtrusion = recipe.parts.find((part) => (
      part.geometry.kind === 'extrusion' && !isSimplePolygon(part.geometry.points)
    ));
    if (invalidExtrusion) {
      setError(`${invalidExtrusion.name} 的多边形面积无效或存在自交`);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const metadata = calculateParametricModelMetadata(recipe);
      const thumbnailModel = createParametricModel(recipe);
      let previewImages: Awaited<ReturnType<typeof renderModelPreviewImages>>;
      try {
        previewImages = await renderModelPreviewImages(thumbnailModel);
      } finally {
        disposeModelObject(thumbnailModel);
      }
      const input: ParametricAssetSaveInput = {
        assetId: asset?.origin === 'user' ? asset.id : undefined,
        expectedRevision: asset?.origin === 'user' ? asset.revision : undefined,
        name: name.trim(),
        tags: tags.split(/[、,，]/).map((tag) => tag.trim()).filter(Boolean),
        defaultUsage: usage,
        recipe,
        intrinsicSize: metadata.intrinsicSize,
        bounds: metadata.bounds,
        pivot: recipe.origin,
        footprints: metadata.footprints,
        ...previewImages,
      };
      const saved = saveLocal ? await saveLocal(input) : await window.electronAPI.modelAssets.saveParametric(input);
      onSaved(saved as ProjectModelAsset);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '模型保存失败');
    } finally {
      setSaving(false);
    }
  };

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.defaultPrevented || event.altKey || event.repeat || saving || dragging) return;
      const key = event.key.toLowerCase();
      const command = event.ctrlKey || event.metaKey;
      if (key === 'escape') {
        event.preventDefault();
        if (editingContour) setEditingContour(false);
        else if (showLeaveGuard) setShowLeaveGuard(false);
        else if (isEditableKeyboardTarget(event.target) && event.target instanceof HTMLElement) event.target.blur();
        else requestClose();
        return;
      }
      if (command && key === 's') {
        event.preventDefault();
        if (!blocked) void save();
        return;
      }
      if (blocked || isEditableKeyboardTarget(event.target)) return;
      if (command) {
        if (key === 'z' || key === 'y') {
          event.preventDefault();
          step(key === 'y' || event.shiftKey ? 'redo' : 'undo');
        } else if (key === 'd' && selected) {
          event.preventDefault();
          addPart(selected.geometry.kind, selected);
        }
        return;
      }
      if (event.shiftKey) return;
      if (key === 'delete' || key === 'backspace') {
        event.preventDefault();
        removeSelected();
      } else if (key === 'f') {
        event.preventDefault();
        setViewRequest({ view: selected ? 'selection' : 'all' });
      } else if (key === 'w') {
        event.preventDefault();
        setMode('translate');
      } else if (key === 'e') {
        event.preventDefault();
        setMode('rotate');
      } else if (key === 'r') {
        event.preventDefault();
        setMode('scale');
      } else if (key === 's') {
        event.preventDefault();
        setSnap(value => !value);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  });


  return (
    <div data-mobile-model={saveLocal ? 'editor' : undefined} className="fixed inset-0 z-[120] flex flex-col bg-slate-950 text-slate-100"
      onFocusCapture={() => { editGroup.current += 1; }}>
      <header inert={blocked || dragging} className="flex h-14 shrink-0 items-center gap-2 border-b border-slate-800 bg-slate-900 px-3">
        <button type="button" onClick={requestClose} className={button} title="关闭建模器 (Esc)" aria-label="关闭建模器"><X size={18} /></button>
        <input aria-label="模型名称" value={name} onChange={e => edit({ name: e.target.value }, selectedId, true)}
          className="w-48 min-w-16 rounded-md border border-transparent bg-slate-800 px-2.5 py-1.5 text-sm font-medium focus:border-blue-500 focus:outline-none" />
        <div className="mx-1 h-5 w-px bg-slate-700" />
        <button type="button" disabled={!history.past.length} onClick={() => step('undo')} className={button} title="撤销 (Ctrl+Z)" aria-label="撤销"><Undo2 size={17} /></button>
        <button type="button" disabled={!history.future.length} onClick={() => step('redo')} className={button} title="重做 (Ctrl+Y)" aria-label="重做"><Redo2 size={17} /></button>
        <div className="flex-1" />
        <TransformModeToolbar mode={mode} onModeChange={next => { if (next !== 'navigate') setMode(next); }}
          snap={snap} onSnapChange={setSnap} showNavigate={false} className="max-lg:[&_kbd]:hidden" />
        <div className="flex-1" />
        <button type="button" disabled={saving} onClick={save} title="保存到资产库 (Ctrl+S)"
          className="flex shrink-0 items-center gap-2 whitespace-nowrap rounded-md bg-blue-600 px-3 py-2 text-sm font-medium hover:bg-blue-500 disabled:opacity-50">
          <Save size={16} />{saving ? '处理中…' : '保存到资产库'}
        </button>
      </header>

      <div inert={blocked} className="flex min-h-0 flex-1">
        <aside inert={dragging} className="flex w-48 shrink-0 flex-col border-r border-slate-800 bg-slate-900 p-3 text-xs lg:w-56">
          <h2 className="mb-2 flex items-center justify-between text-xs font-medium text-slate-300">
            部件 <span className="font-mono text-[11px] text-slate-500">{recipe.parts.length} / {MAX_PARAMETRIC_MODEL_PARTS}</span>
          </h2>
          <div className="mb-3 grid grid-cols-5 gap-1">
            {(Object.keys(shapes) as ModelPrimitiveKind[]).map(kind => {
              const { icon: Icon, label } = shapes[kind];
              return <button key={kind} type="button" title={atLimit ? '已达到部件上限' : label} aria-label={`添加${label}`}
                disabled={atLimit} onClick={() => addPart(kind)}
                className="flex min-w-0 flex-col items-center gap-1 rounded-md bg-slate-800 py-2 text-[10px] text-slate-300 hover:bg-slate-700 disabled:opacity-30">
                <Icon size={16} />{kind === 'extrusion' ? '挤出' : label}
              </button>;
            })}
          </div>
          <nav aria-label="部件列表" className="min-h-0 flex-1 space-y-0.5 overflow-y-auto border-t border-slate-800 py-2">
            {rows.map(({ part, depth }) => {
              const active = selectedId === part.id;
              const Icon = shapes[part.geometry.kind].icon;
              return <button key={part.id} type="button" ref={active ? activeRow : null} aria-pressed={active}
                onClick={() => select(part.id)} onDoubleClick={() => setViewRequest({ view: 'selection' })}
                title={`${part.name} · 双击聚焦`} style={{ paddingLeft: 8 + Math.min(depth, 5) * 12 }}
                className={`flex w-full items-center gap-2 rounded-md py-2 pr-2 text-left text-xs ${active ? 'bg-blue-500/20 text-blue-200' : 'text-slate-300 hover:bg-slate-800'}`}>
                <Icon size={15} className="shrink-0" /><span className="min-w-0 flex-1 truncate">{part.name || '未命名部件'}</span>
                <span className="h-2.5 w-2.5 shrink-0 rounded-sm border border-white/20" style={{ backgroundColor: part.material.color }} />
              </button>;
            })}
            {!rows.length && <p className="px-1 py-4 text-xs text-slate-400">点击上方形状添加部件</p>}
          </nav>
          <div className="mt-2 flex gap-1.5">
            <button type="button" title="复制部件 (Ctrl+D)" disabled={!selected || atLimit} onClick={() => selected && addPart(selected.geometry.kind, selected)}
              className="flex flex-1 items-center justify-center gap-1 rounded-md bg-slate-800 py-2 text-xs hover:bg-slate-700 disabled:opacity-30"><Copy size={14} />复制</button>
            <button type="button" title="删除部件 (Delete)" disabled={!selected} onClick={removeSelected}
              className="flex flex-1 items-center justify-center gap-1 rounded-md bg-slate-800 py-2 text-xs hover:bg-rose-950 hover:text-rose-200 disabled:opacity-30"><Trash2 size={14} />删除</button>
          </div>
        </aside>
        <main className="relative min-h-0 min-w-0 flex-1 overflow-hidden bg-[radial-gradient(ellipse_at_top,#1b2941,#080f1c)]">
          <Canvas frameloop="demand" dpr={[1, 1.75]} camera={{ position: [4, 3, 6], fov: 48, near: 0.005 }}>
            <ModelPreview recipe={recipe} selectedId={selectedId} mode={mode} snap={snap} onSelect={select}
              viewRequest={viewRequest} onTransform={transform} onDragging={setDragging} />
          </Canvas>
          <div inert={dragging} className="absolute right-3 top-3 flex items-center rounded-lg border border-slate-700 bg-slate-900/90 p-0.5 text-xs shadow-md">
            {(['front', 'side', 'top'] as const).map(view =>
              <button key={view} type="button" className={button} onClick={() => setViewRequest({ view })}>
                {{ front: '正视', side: '侧视', top: '俯视' }[view]}
              </button>)}
            <span className="mx-1 h-4 w-px bg-slate-700" />
            <button type="button" className={button} disabled={!selected} onClick={() => setViewRequest({ view: 'selection' })} title="聚焦所选部件 (F)" aria-label="聚焦所选部件"><Focus size={15} /></button>
            <button type="button" className={button} onClick={() => setViewRequest({ view: 'all' })} title="显示全部" aria-label="显示全部"><Maximize size={15} /></button>
            <button type="button" className={button} onClick={() => setViewRequest({ view: 'home' })} title="重置视角" aria-label="重置视角"><RotateCcw size={15} /></button>
          </div>
          <div className="pointer-events-none absolute inset-x-0 bottom-0 flex flex-wrap items-center justify-between gap-1 bg-slate-950/70 px-3 py-2 text-[11px] text-slate-400">
            <span>{saveLocal ? '点选部件 · 拖动彩色轴 · 双指缩放' : '左键点选 / 拖动旋转 · 右键平移 · 滚轮缩放 · F 聚焦'}</span>
            <span className={snap ? 'text-emerald-300' : ''}>{snap ? '吸附 0.1 米 / 5°' : '自由变换'}</span>
          </div>
        </main>
        <ModelInspector draft={draft} selected={selected} rows={rows} dragging={dragging} tab={tab} setTab={setTab}
          onDraft={changes => edit(changes, selectedId, true)} onPart={updatePart}
          onParent={parent => selected && editRecipe(() => changeParent(recipe, selected.id, parent))}
          onGround={() => selected && editRecipe(() => groundPart(recipe, selected.id))}
          onContour={() => setEditingContour(true)} onTexture={loadTexture} />
      </div>
      {error && <section role="alert" className="absolute left-1/2 top-16 z-10 flex max-w-lg -translate-x-1/2 items-center gap-3 rounded-lg border border-rose-800 bg-rose-950 px-3 py-2 text-sm text-rose-100 shadow-lg">
        {error}<button type="button" aria-label="关闭提示" onClick={() => setError(null)}><X size={16} /></button>
      </section>}
      {editingContour && selected?.geometry.kind === 'extrusion' && <ContourEditor points={selected.geometry.points} snap={snap}
        onCancel={() => setEditingContour(false)} onApply={points => {
          const geometry = selected.geometry;
          if (geometry.kind === 'extrusion' && JSON.stringify(geometry.points) !== JSON.stringify(points)) {
            updatePart({ geometry: { ...geometry, points } });
          }
          setEditingContour(false);
        }} />}
      {showLeaveGuard && <div role="dialog" aria-modal="true" aria-label="放弃未保存修改" className="fixed inset-0 z-[140] grid place-items-center bg-black/70">
        <div className="w-[min(380px,95vw)] rounded-xl border border-slate-700 bg-slate-900 p-5 shadow-2xl">
          <h3 className="text-lg font-semibold">放弃未保存修改？</h3>
          <p className="mt-2 text-sm text-slate-400">当前模型的修改尚未保存到资产库。</p>
          <div className="mt-5 flex justify-end gap-2">
            <button type="button" autoFocus onClick={() => setShowLeaveGuard(false)} className="rounded bg-slate-700 px-4 py-2">继续编辑</button>
            <button type="button" onClick={onClose} className="rounded bg-red-700 px-4 py-2">放弃修改</button>
          </div>
        </div>
      </div>}
    </div>
  );
};

export default ModelerWorkspace;
