import React, { useState } from 'react';
import type { Frame, ObjectMotion, Position, ProjectDocument } from '../../types';
import { getStageXBounds } from '../../utils/coordinates';
import { getEffectivelyLockedPerformerIds } from '../../utils/performer-locking';
import { findTransitionSegment, getDefaultBezierControlPoints } from '../../utils/transitions';
import { editTransition, onStage, shiftStart } from '../../mobile/choreography';
import { MobileNumberInput } from './MobileNumberInput';

interface Props {
  doc: ProjectDocument;
  from: Frame;
  to: Frame;
  selected: string[];
  commit: (doc: ProjectDocument) => void;
}

export function MobileTransition({ doc, from, to, selected, commit }: Props) {
  const [actorId, setActorId] = useState(selected[0]);
  const [drag, setDrag] = useState<{ index: number; point: Position; pointer: number } | null>(null);
  const actors = onStage(doc, from).filter((p) => to.positions[p.id]);
  const actor = actors.find((p) => p.id === actorId) ?? actors[0];
  const id = actor?.id;
  const locked = getEffectivelyLockedPerformerIds(doc.performers, doc.performerGroups).has(id);
  const gap = to.startTime - from.startTime - from.duration;
  const segment = findTransitionSegment(doc.transitions ?? [], from.id, to.id);
  const motion = segment?.objectMotions[id] ?? {};
  const start = from.positions[id],
    end = to.positions[id];
  const fallback = start && end ? getDefaultBezierControlPoints(start, end) : [];
  const points = fallback.map((p, i) => (drag?.index === i ? drag.point : motion.controlPoints?.[i] ?? p));
  const update = (patch: ObjectMotion | null) =>
    commit(
      editTransition(doc, from, to, {
        actorId: id,
        motion: patch ? { ...motion, ...patch } : null,
      })
    );
  const bounds = getStageXBounds(doc.stageConfig);
  const path = (p: Position) => p.x + ',' + p.y;
  const bezier = motion.pathType === 'bezier';
  return (
    <>
      <strong>
        {from.name} → {to.name}
      </strong>
      <div className="mobile-fields">
        <label>
          转场间隔（秒）
          <MobileNumberInput
            min={0}
            max={600}
            step={0.1}
            value={Math.max(0, gap) / 1000}
            onValueChange={(v) => commit(shiftStart(doc, to.id, from.startTime + from.duration + v * 1000))}
          />
        </label>
        {gap > 0 && (
          <label>
            移动时长（秒）
            <MobileNumberInput
              min={0}
              max={gap / 1000}
              step={0.1}
              value={Math.min(segment?.duration ?? gap, gap) / 1000}
              onValueChange={(v) => commit(editTransition(doc, from, to, { duration: v * 1000 }))}
            />
          </label>
        )}
      </div>
      {gap <= 0 ? (
        <p className="mobile-muted">将间隔设为大于 0 秒即可编辑走位。</p>
      ) : (
        <>
          <label className="mobile-toggle">
            <input
              type="checkbox"
              checked={segment?.duration == null}
              onChange={(e) =>
                commit(editTransition(doc, from, to, { duration: e.target.checked ? undefined : gap }))
              }
            />
            移动时长跟随间隔
          </label>
          {!actor ? (
            <p className="mobile-muted">相邻队形没有共同在场的演员或道具。</p>
          ) : (
            <>
              <label>
                走位对象
                <select value={id} onChange={(e) => setActorId(e.target.value)}>
                  {actors.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              {locked && <p className="mobile-muted">已锁定，解锁后可调整路径。</p>}
              <fieldset className="mobile-form" disabled={locked}>
                <div className="mobile-tabs">
                  <button aria-pressed={!bezier} onClick={() => update({ pathType: 'linear' })}>
                    直线
                  </button>
                  <button
                    aria-pressed={bezier}
                    onClick={() => update({ pathType: 'bezier', controlPoints: points })}
                  >
                    贝塞尔曲线
                  </button>
                </div>
                <svg
                  className="mobile-path"
                  viewBox={[bounds.min - 6, -8, bounds.max - bounds.min + 12, 116].join(' ')}
                  aria-label="转场路径预览"
                  onPointerMove={(e) => {
                    if (!drag || drag.pointer !== e.pointerId) return;
                    const matrix = e.currentTarget.getScreenCTM();
                    if (!matrix) return;
                    const point = new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix.inverse());
                    setDrag({
                      ...drag,
                      point: {
                        ...drag.point,
                        x: Math.max(bounds.min, Math.min(bounds.max, point.x)),
                        y: Math.max(0, Math.min(100, point.y)),
                      },
                    });
                  }}
                  onPointerUp={(e) => {
                    if (drag?.pointer === e.pointerId) {
                      update({ controlPoints: points });
                      setDrag(null);
                    }
                  }}
                  onPointerCancel={() => setDrag(null)}
                  onLostPointerCapture={() => setDrag(null)}
                >
                  <rect width="100" height="100" fill="#182e43" stroke="#526883" />
                  <path d="M50 0V100M0 50H100" stroke="#42566a" strokeDasharray="2 3" />
                  <path
                    d={
                      'M' +
                      path(start) +
                      (bezier ? ' C' + points.map(path).join(' ') + ' ' : ' L') +
                      path(end)
                    }
                    fill="none"
                    stroke={actor.color}
                    strokeWidth="1.8"
                  />
                  <circle cx={start.x} cy={start.y} r={3} fill={actor.color} />
                  <circle cx={end.x} cy={end.y} r={3} fill="#0b1424" stroke={actor.color} strokeWidth="1.5" />
                  {bezier &&
                    points.map((point, i) => (
                      <g key={i}>
                        <path
                          d={'M' + path(i ? end : start) + ' L' + path(point)}
                          stroke="#89adc6"
                          strokeDasharray="2 2"
                        />
                        <circle cx={point.x} cy={point.y} r={5} fill="#5eead4" />
                        <text x={point.x} y={point.y + 2} textAnchor="middle" fontSize={6}>
                          {i + 1}
                        </text>
                        <circle
                          cx={point.x}
                          cy={point.y}
                          r={10}
                          fill="transparent"
                          onPointerDown={(e) => {
                            if (locked || drag) return;
                            e.currentTarget.setPointerCapture(e.pointerId);
                            setDrag({ index: i, point, pointer: e.pointerId });
                          }}
                        />
                      </g>
                    ))}
                </svg>
                <p className="mobile-muted">
                  实心为起点，空心为终点。{bezier && '拖动编号调整曲线，或输入精确坐标。'}
                </p>
                {bezier &&
                  points.map((point, i) => (
                    <div key={i} className="mobile-fields">
                      {(['x', 'y', 'z'] as const).map((axis) => (
                        <label key={axis}>
                          {i + 1} · {axis.toUpperCase()}
                          {axis === 'z' ? ' 米' : ' %'}
                          <MobileNumberInput
                            step={0.1}
                            min={axis === 'x' ? bounds.min : 0}
                            max={axis === 'x' ? bounds.max : 100}
                            value={Number((point[axis] ?? 0).toFixed(2))}
                            onValueChange={(v) =>
                              update({
                                controlPoints: points.map((p, j) => (j === i ? { ...p, [axis]: v } : p)),
                              })
                            }
                          />
                        </label>
                      ))}
                    </div>
                  ))}
                <label>
                  转场朝向
                  <select
                    value={motion.rotationMode ?? ''}
                    onChange={(e) =>
                      update({ rotationMode: (e.target.value || undefined) as ObjectMotion['rotationMode'] })
                    }
                  >
                    <option value="">跟随队形</option>
                    <option value="fixed">保持朝向</option>
                    <option value="lerp">最短路径</option>
                    <option value="direct">按实际角度</option>
                  </select>
                </label>
                {motion.rotationMode && (
                  <div className="mobile-fields">
                    <label>
                      起始角度 °
                      <MobileNumberInput
                        value={motion.startRotation ?? from.rotations?.[id] ?? actor.rotation ?? 0}
                        onValueChange={(v) => update({ startRotation: v })}
                      />
                    </label>
                    {motion.rotationMode !== 'fixed' && (
                      <label>
                        结束角度 °
                        <MobileNumberInput
                          value={motion.endRotation ?? to.rotations?.[id] ?? actor.rotation ?? 0}
                          onValueChange={(v) => update({ endRotation: v })}
                        />
                      </label>
                    )}
                  </div>
                )}
                <button
                  className="mobile-secondary"
                  disabled={!segment?.objectMotions[id]}
                  onClick={() => update(null)}
                >
                  重置此对象的路径与朝向
                </button>
              </fieldset>
            </>
          )}
          {segment && (
            <button
              className="mobile-danger"
              onClick={() => commit({ ...doc, transitions: doc.transitions?.filter((t) => t !== segment) })}
            >
              清除本段转场设置
            </button>
          )}
        </>
      )}
    </>
  );
}
