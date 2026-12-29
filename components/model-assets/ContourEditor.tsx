import React, { useRef, useState } from 'react';
import { Minus, Plus, RotateCcw, X } from 'lucide-react';
import type { ModelVector2 } from '../../types';
import { parseContour } from '../../utils/modeler';

function formatPoints(points: ModelVector2[]) {
  return points.map(({ x, y }) => `${x}, ${y}`).join('\n');
}

function viewFor(points: ModelVector2[]) {
  const xs = points.map(p => p.x);
  const ys = points.map(p => p.y);
  const width = Math.max(...xs) - Math.min(...xs);
  const height = Math.max(...ys) - Math.min(...ys);
  const span = Math.max(0.1, width, height) * 1.5;
  return {
    span,
    left: (Math.min(...xs) + Math.max(...xs) - span) / 2,
    top: (Math.min(...ys) + Math.max(...ys) + span) / 2,
  };
}

interface ContourEditorProps {
  points: ModelVector2[];
  snap: boolean;
  onCancel: () => void;
  onApply: (points: ModelVector2[]) => void;
}

export default function ContourEditor({ points, snap, onCancel, onApply }: ContourEditorProps) {
  const [text, setText] = useState(() => formatPoints(points));
  const [selected, setSelected] = useState(0);
  const [view, setView] = useState(() => viewFor(points));
  const drag = useRef<{ index: number; pointer: number } | null>(null);
  const parsed = parseContour(text);
  const vertices = parsed.points;
  const active = Math.min(selected, vertices.length - 1);
  const project = (point: ModelVector2) => ({
    x: (point.x - view.left) / view.span * 320,
    y: (view.top - point.y) / view.span * 320,
  });

  function insertAfter(index: number) {
    const a = vertices[index];
    const b = vertices[(index + 1) % vertices.length];
    if (!a || !b) return;
    const next = [...vertices];
    next.splice(index + 1, 0, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
    setText(formatPoints(next));
    setSelected(index + 1);
  }

  return (
    <div className="fixed inset-0 z-[150] grid place-items-center bg-black/70 p-3" role="dialog" aria-modal="true" aria-label="编辑挤出轮廓">
      <div className="w-full max-w-xl max-h-full overflow-auto rounded-xl border border-slate-700 bg-slate-900 p-4 shadow-xl">
        <header className="mb-3 flex items-center justify-between">
          <h2 className="font-medium">编辑轮廓 · 俯视图</h2>
          <button type="button" aria-label="关闭轮廓编辑" onClick={onCancel}><X size={18} /></button>
        </header>
        <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_175px]">
          <div>
            <svg viewBox="0 0 320 320" aria-label="拖动顶点，点击边线添加顶点"
              className="aspect-square max-h-[45vh] w-full touch-none select-none rounded-lg bg-slate-950"
              onPointerMove={event => {
                const matrix = event.currentTarget.getScreenCTM();
                if (!matrix || drag.current?.pointer !== event.pointerId) return;
                const { x, y } = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
                const divisor = snap && !event.altKey ? 10 : 1000;
                const round = (value: number) => Math.round(value * divisor) / divisor;
                const next = [...vertices];
                next[drag.current.index] = {
                  x: round(view.left + Math.min(314, Math.max(6, x)) / 320 * view.span),
                  y: round(view.top - Math.min(314, Math.max(6, y)) / 320 * view.span),
                };
                setText(formatPoints(next));
              }}
              onLostPointerCapture={() => { drag.current = null; }}
            >
              <defs><pattern id="modeler-grid" width="20" height="20" patternUnits="userSpaceOnUse"><path d="M 20 0 H 0 V 20" fill="none" stroke="#1e293b" /></pattern></defs>
              <rect width="320" height="320" fill="url(#modeler-grid)" />
              <polygon points={vertices.map(project).map(p => `${p.x},${p.y}`).join(' ')}
                fill={parsed.error ? '#fb718533' : '#3b82f633'} stroke={parsed.error ? '#fb7185' : '#60a5fa'} strokeWidth="2" />
              {vertices.map((v, i) => {
                const a = project(v);
                const b = project(vertices[(i + 1) % vertices.length]);
                return <line key={i} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="transparent" strokeWidth="14"
                  className="cursor-copy" onClick={() => { if (!parsed.error) insertAfter(i); }} />;
              })}
              {vertices.map((v, i) => {
                const p = project(v);
                return <g key={i} transform={`translate(${p.x} ${p.y})`} className="cursor-grab"
                  onPointerDown={event => {
                    if (event.button !== 0 || drag.current) return;
                    event.currentTarget.setPointerCapture(event.pointerId);
                    drag.current = { index: i, pointer: event.pointerId };
                    setSelected(i);
                  }}>
                  <circle r="10" fill={active === i ? '#2563eb' : '#334155'} stroke="#bfdbfe" />
                  <text y="4" fill="white" fontSize="11" textAnchor="middle">{i + 1}</text>
                </g>;
              })}
            </svg>
            <p className="mt-2 text-xs text-slate-400">拖动顶点调整，点击边线加点。{snap && '按住 Alt 暂停吸附。'}</p>
          </div>
          <div className="flex min-w-0 flex-col gap-2">
            <label className="text-xs text-slate-300">顶点坐标（米） · 每行 x, y
              <textarea value={text} spellCheck={false} rows={7}
                onChange={event => setText(event.target.value)}
                onBlur={() => { if (!parsed.error) setView(viewFor(vertices)); }}
                className="mt-2 block w-full rounded-md border border-slate-600 bg-slate-950 p-2 font-mono text-sm text-slate-100" />
            </label>
            <div className="flex gap-2 text-xs">
              <button type="button" disabled={!!parsed.error} onClick={() => insertAfter(active)} className="flex flex-1 items-center justify-center gap-1 rounded bg-slate-700 py-2 disabled:opacity-40"><Plus size={14} />加点</button>
              <button type="button" disabled={vertices.length <= 3} onClick={() => {
                setText(formatPoints(vertices.filter((_, index) => index !== active)));
                setSelected(Math.max(0, active - 1));
              }} className="flex flex-1 items-center justify-center gap-1 rounded bg-slate-700 py-2 disabled:opacity-40"><Minus size={14} />删点</button>
            </div>
            <button type="button" onClick={() => { setView(viewFor(points)); setText(formatPoints(points)); setSelected(0); }}
              className="flex items-center justify-center gap-1 py-1 text-xs text-slate-300"><RotateCcw size={12} />恢复原轮廓</button>
          </div>
        </div>
        {parsed.error && <div className="mt-2 text-sm text-rose-300" role="alert">{parsed.error}</div>}
        <footer className="mt-4 flex justify-end gap-2 text-sm">
          <button type="button" onClick={onCancel} className="rounded-md px-4 py-2 hover:bg-slate-800">取消</button>
          <button type="button" autoFocus disabled={!!parsed.error} onClick={() => onApply(vertices)}
            className="rounded-md bg-blue-600 px-4 py-2 disabled:opacity-40">应用轮廓</button>
        </footer>
      </div>
    </div>
  );
}
