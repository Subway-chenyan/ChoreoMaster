import React from 'react';
import { ArrowDownToLine, ImagePlus, Pentagon, RotateCcw, X } from 'lucide-react';
import * as THREE from 'three';
import type { ModelPart, ModelVector3 } from '../../types';
import type { ModelDraft, modelTree } from '../../utils/modeler';
import { EditableNumberInput } from '../FormControls';

const fieldStyle = 'w-full min-w-0 rounded-md border border-slate-700 bg-slate-950/60 px-2 py-1.5 text-sm text-slate-100 focus:border-blue-500 focus:outline-none';
const axes = ['x', 'y', 'z'] as const;
const dimensions = { width: '宽', height: '高', depth: '深', radius: '半径' };
const labels = { position: '位置 · 米', rotation: '旋转 · 度', scale: '缩放 · 倍' };
const axisColors = { x: 'text-rose-300', y: 'text-emerald-300', z: 'text-sky-300' };

function NumberField({ label, value, onChange, min, step = 0.1 }: {
  label: string; value: number; onChange: (n: number) => void; min?: number; step?: number;
}) {
  return <EditableNumberInput aria-label={label} value={value} min={min} step={step}
    formatValue={n => String(Number(n.toFixed(5)))}
    onChange={n => {
      if (n !== Number(value.toFixed(5))) onChange(min == null ? n : Math.max(min, n));
    }}
    onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }}
    className={`${fieldStyle} mt-1 !px-1.5 !text-xs tabular-nums`} />;
}

function VectorFields({ label, value, step, onChange }: {
  label: string; value: ModelVector3; step: number; onChange: (axis: keyof ModelVector3, n: number) => void;
}) {
  return <div className="grid grid-cols-3 gap-1.5">
    {axes.map(axis => <label key={axis} className={`min-w-0 text-[11px] ${axisColors[axis]}`}>
      {axis.toUpperCase()}
      <NumberField label={`${label} ${axis.toUpperCase()}`} value={value[axis]} step={step} onChange={n => onChange(axis, n)} />
    </label>)}
  </div>;
}

interface InspectorProps {
  draft: ModelDraft;
  selected: ModelPart | null;
  rows: ReturnType<typeof modelTree>;
  onDraft: (changes: Partial<ModelDraft>) => void;
  onPart: (updates: Partial<ModelPart>, grouped?: boolean) => void;
  onParent: (parent?: string) => void;
  onGround: () => void;
  onContour: () => void;
  onTexture: (file: File) => void;
  tab: 'part' | 'asset';
  dragging: boolean;
  setTab: (tab: 'part' | 'asset') => void;
}

export default function ModelInspector({ draft, selected, rows, onDraft, onPart, onParent, onGround, onContour, onTexture, tab, setTab, dragging }: InspectorProps) {
  const { recipe } = draft;
  const texture = selected?.material.baseColorTexture;
  const geometry = selected?.geometry;
  const active = selected ? tab : 'asset';
  return (
    <aside inert={dragging} className="flex w-64 shrink-0 flex-col border-l border-slate-800 bg-slate-900 lg:w-72">
      <div className="mx-3 my-3 flex shrink-0 rounded-lg bg-slate-950/70 p-1 text-xs">
        {(['part', 'asset'] as const).map(key =>
          <button key={key} type="button" disabled={key === 'part' && !selected} aria-pressed={active === key}
            onClick={() => setTab(key)}
            className={`flex-1 rounded-md py-2 disabled:opacity-40 ${active === key ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-white'}`}>
            {key === 'part' ? '部件属性' : '资产设置'}
          </button>)}
      </div>
      <div key={active === 'part' ? selected?.id : 'asset'} className="min-h-0 space-y-4 overflow-y-auto px-3 pb-5 text-xs text-slate-400 [scrollbar-gutter:stable]">
        {active === 'asset' && <>
          <label className="block">默认用途
            <select value={draft.usage} onChange={e => onDraft({ usage: e.target.value === 'platform' ? 'platform' : 'prop' })} className={`${fieldStyle} mt-1`}>
              <option value="prop">普通道具</option><option value="platform">高台</option>
            </select>
          </label>
          <label className="block">标签
            <input value={draft.tags} onChange={e => onDraft({ tags: e.target.value })} className={`${fieldStyle} mt-1`} placeholder="道具、门板" />
          </label>
          <section className="border-t border-slate-800 pt-3">
            <h3 className="mb-2 font-medium text-slate-200">整体原点 · 米</h3>
            <VectorFields label="整体原点" value={recipe.origin} step={0.1}
              onChange={(axis, n) => onDraft({ recipe: { ...recipe, origin: { ...recipe.origin, [axis]: n } } })} />
          </section>
        </>}
        {active === 'part' && selected && geometry && <>
          <div className="flex items-center gap-2">
            <input aria-label="部件名称" value={selected.name} maxLength={120} onChange={e => onPart({ name: e.target.value }, true)} className={fieldStyle} />
            <label title={texture ? '移除底图后显示颜色' : '部件颜色'} className="shrink-0">
              <input type="color" aria-label="部件颜色" value={selected.material.color}
                onChange={e => onPart({ material: { ...selected.material, color: e.target.value } }, true)}
                className="block h-8 w-9 cursor-pointer rounded border border-slate-600 bg-slate-800 p-0.5" />
            </label>
          </div>
          <section>
            <h3 className="mb-1 font-medium text-slate-200">几何尺寸 · 米</h3>
            <div className="flex gap-1.5">
              {(Object.keys(dimensions) as Array<keyof typeof dimensions>).map(key => {
                if (!(key in geometry)) return null;
                const value = Number(geometry[key as keyof typeof geometry]);
                return <label key={key} className="min-w-0 flex-1 text-[11px]">{dimensions[key]}
                  <NumberField label={dimensions[key]} value={value} min={0.001}
                    onChange={n => { if (n !== value) onPart({ geometry: { ...geometry, [key]: n } }, true); }} />
                </label>;
              })}
            </div>
            {geometry.kind === 'extrusion' && <button type="button" onClick={onContour}
              className="mt-2 flex w-full items-center justify-center gap-2 rounded-md bg-blue-500/15 py-2 text-blue-200 hover:bg-blue-500/30">
              <Pentagon size={14} />编辑轮廓 · {geometry.points.length} 个顶点
            </button>}
          </section>
          {(['position', 'rotation', 'scale'] as const).map(field => {
            const vector = selected[field];
            const degrees = field === 'rotation';
            const value = degrees ? { x: THREE.MathUtils.radToDeg(vector.x), y: THREE.MathUtils.radToDeg(vector.y), z: THREE.MathUtils.radToDeg(vector.z) } : vector;
            const reset = field === 'scale' ? 1 : 0;
            return <section key={field}>
              <div className="mb-1 flex items-center justify-between">
                <h3 className="font-medium text-slate-200">{labels[field]}</h3>
                {field === 'position'
                  ? <button type="button" onClick={onGround} title="将部件及子部件的最低点对齐地面" className="flex items-center gap-1 text-blue-300 hover:text-white"><ArrowDownToLine size={13} />贴地</button>
                  : <button type="button" onClick={() => onPart({ [field]: { x: reset, y: reset, z: reset } })}
                    disabled={axes.every(axis => vector[axis] === reset)} title={degrees ? '重置旋转' : '重置缩放'}
                    className="flex items-center gap-1 hover:text-white disabled:opacity-30"><RotateCcw size={12} />重置</button>}
              </div>
              <VectorFields label={labels[field]} value={value} step={degrees ? 5 : 0.1}
                onChange={(axis, n) => {
                  if (field === 'scale' && n === 0) return;
                  onPart({ [field]: { ...vector, [axis]: degrees ? THREE.MathUtils.degToRad(n) : n } }, true);
                }} />
            </section>;
          })}
          <label className="block border-t border-slate-800 pt-3">父级
            <select value={selected.parentId ?? ''} onChange={e => onParent(e.target.value || undefined)} className={`${fieldStyle} mt-1`}>
              <option value="">根级</option>
              {rows.filter(row => row.part.id !== selected.id && !row.ancestors.includes(selected.id)).map(({ part }) =>
                <option key={part.id} value={part.id}>{part.name}</option>)}
            </select>
          </label>
          <div className="flex items-center gap-2">
            <label className="relative flex min-w-0 flex-1 cursor-pointer items-center justify-center gap-2 rounded-md border border-dashed border-slate-600 px-2 py-2 hover:text-white focus-within:border-blue-400">
              <ImagePlus className="shrink-0" size={14} /><span className="truncate">{texture ? texture.fileName || '替换底图' : '添加底图'}</span>
              <input type="file" aria-label="选择底图" accept="image/png,image/jpeg,image/webp" className="sr-only"
                onChange={event => {
                  const file = event.target.files?.[0];
                  event.target.value = '';
                  if (file) onTexture(file);
                }} />
            </label>
            {texture && <button type="button" aria-label="移除底图" title="移除底图" className="p-2 hover:text-rose-300"
              onClick={() => onPart({ material: { color: selected.material.color } })}><X size={15} /></button>}
          </div>
        </>}
      </div>
    </aside>
  );
}
