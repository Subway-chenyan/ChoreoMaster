import React, { useState } from 'react';
import { Check, Plus, Trash2 } from 'lucide-react';
import type { Frame, Performer, PerformerGroup, ProjectDocument } from '../../types';
import { newId } from '../../mobile/project-store';
import { addActor, moveActors } from '../../mobile/editor-model';
import { changeFrame, updateActor } from '../../mobile/choreography';
import { getPerformerDimensions } from '../../electron/stage-defaults';
import { getStageXBounds } from '../../utils/coordinates';
import { resolveGroupAction, isPerformerGroupCompatible } from '../../utils/performer-grouping';
import { showPerformersInAllFrames } from '../../utils/performer-visibility';
import { MobileNotes } from './MobileNotes';
import { MobileNumberInput } from './MobileNumberInput';

type Props = {
  doc: ProjectDocument;
  frame?: Frame;
  locked: string[];
  selected: string[];
  select: (ids: string[]) => void;
  commit: (next: ProjectDocument) => void;
  onDelete: () => void;
  onCopy: (duplicate: boolean) => void;
  onClose: () => void;
  onModels: () => void;
};
const colors = ['#38bdf8', '#f472b6', '#a78bfa', '#34d399', '#fbbf24', '#fb923c'];

function Groups({ doc, frame, selected, locked, select, commit, onClose }: Props) {
  const [name, setName] = useState('');
  const [confirm, setConfirm] = useState('');
  const action = resolveGroupAction(doc.performers, selected, selected[0]);
  const ids = action?.performerIds.filter((id) => !locked.includes(id)) ?? [];
  const assign = (group?: PerformerGroup, create = false) =>
    commit({
      ...doc,
      performerGroups: create && group ? [...doc.performerGroups, group] : doc.performerGroups,
      performers: doc.performers.map((p) => (ids.includes(p.id) ? { ...p, groupId: group?.id } : p)),
    });
  return (
    <>
      <p className="mobile-muted">
        已选 {ids.length} 个可分组{action?.performerType === 'prop' ? '道具' : '演员'}
        ，只处理与首选项同类且未锁定的对象。
      </p>
      <div className="mobile-inline">
        <input
          placeholder="新组名称"
          aria-label="新组名称"
          maxLength={50}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <button
          className="mobile-chip"
          disabled={!name.trim() || !ids.length}
          onClick={() => {
            assign(
              {
                id: newId(),
                name: name.trim(),
                type: action?.performerType,
                color: colors[0],
                collapsed: false,
              },
              true
            );
            setName('');
          }}
        >
          新建并加入
        </button>
      </div>
      <button className="mobile-secondary" disabled={!ids.length} onClick={() => assign()}>
        所选移出分组
      </button>
      {doc.performerGroups.map((g) => {
        const patch = (values: Partial<PerformerGroup>) =>
          commit({
            ...doc,
            performerGroups: doc.performerGroups.map((group) =>
              group === g ? { ...group, ...values } : group
            ),
          });
        const members = doc.performers.filter((p) => p.groupId === g.id);
        const editable = members.filter((p) => !locked.includes(p.id));
        const hidden = frame?.hiddenGroupIds ?? [];
        const show = hidden.includes(g.id);
        return (
          <div className="mobile-form mobile-inset" key={g.id}>
            <div className="mobile-inline">
              <input
                aria-label="分组颜色"
                type="color"
                value={g.color}
                onChange={(e) => patch({ color: e.target.value })}
              />
              <input aria-label="分组名称" value={g.name} onChange={(e) => patch({ name: e.target.value })} />
              <button className="mobile-chip" onClick={() => patch({ collapsed: !g.collapsed })}>
                {g.collapsed ? '展开' : '收起'}
              </button>
            </div>
            <div className="mobile-inline">
              <span>
                {g.type === 'prop' ? '道具' : '演员'} · {members.length} 项
              </span>
              <label className="mobile-toggle">
                <input
                  type="checkbox"
                  checked={Boolean(g.locked)}
                  onChange={(e) => patch({ locked: e.target.checked })}
                />
                锁定整组
              </label>
            </div>
            {!g.collapsed && (
              <div className="mobile-action-grid">
                <button
                  disabled={
                    !ids.length || g.locked || !action || !isPerformerGroupCompatible(g, action.performerType)
                  }
                  onClick={() => assign(g)}
                >
                  加入此组
                </button>
                <button
                  disabled={!members.length}
                  onClick={() => {
                    select(members.map((p) => p.id));
                    onClose();
                  }}
                >
                  选择整组
                </button>
                <button
                  disabled={!frame}
                  onClick={() =>
                    frame &&
                    commit(
                      changeFrame(doc, frame.id, {
                        hiddenGroupIds: show ? hidden.filter((id) => id !== g.id) : [...hidden, g.id],
                      })
                    )
                  }
                >
                  {show ? '本段显示' : '本段隐藏'}
                </button>
                <button
                  disabled={!editable.length}
                  onClick={() =>
                    commit({
                      ...doc,
                      frames: showPerformersInAllFrames(
                        doc.frames,
                        doc.performers,
                        editable.map((p) => p.id),
                        [g.id]
                      ),
                    })
                  }
                >
                  全场显示
                </button>
                <button
                  disabled={!editable.length}
                  onClick={() =>
                    commit({
                      ...doc,
                      performers: doc.performers.map((p) =>
                        editable.includes(p) ? { ...p, color: g.color } : p
                      ),
                    })
                  }
                >
                  统一组色
                </button>
                <button
                  disabled={g.locked}
                  onClick={() => {
                    if (confirm !== g.id) {
                      setConfirm(g.id);
                      return;
                    }
                    commit({
                      ...doc,
                      performerGroups: doc.performerGroups.filter((group) => group !== g),
                      performers: doc.performers.map((p) =>
                        p.groupId === g.id ? { ...p, groupId: undefined } : p
                      ),
                      frames: doc.frames.map((f) => ({
                        ...f,
                        hiddenGroupIds: f.hiddenGroupIds?.filter((id) => id !== g.id),
                      })),
                    });
                  }}
                >
                  {confirm === g.id ? '确认解散' : '解散分组'}
                </button>
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}

export function MobileActors(props: Props) {
  const { doc, frame, locked, selected, select, commit } = props;
  const [name, setName] = useState('');
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState('演员');
  const [multi, setMulti] = useState(false);
  const [tab, setTab] = useState('属性');
  const actor = doc.performers.find((p) => p.id === selected[0]);
  const pos = actor && frame?.positions[actor.id];
  const bounds = getStageXBounds(doc.stageConfig);
  const isProp = actor?.type === 'prop';
  const batch = doc.performers.filter((p) => selected.includes(p.id) && !locked.includes(p.id));
  const filtered = doc.performers.filter((p) =>
    (p.name + ' ' + p.label).toLowerCase().includes(query.toLowerCase())
  );
  const update = (patch: Partial<Performer>) => actor && commit(updateActor(doc, actor, patch));
  const add = () => {
    const n = doc.performers.length + 1;
    const prop = kind !== '演员';
    const item: Performer = {
      id: newId(),
      name: name.trim() || kind + ' ' + n,
      label: prop ? kind : String(n),
      color: colors[(n - 1) % colors.length],
      shape: prop ? 'square' : 'circle',
      type: prop ? 'prop' : 'performer',
      ...(prop
        ? {
            width: 2,
            depth: 1,
            height: kind === '平台' ? 0.5 : 1,
            propCategory: kind === '平台' ? 'platform' : 'prop',
          }
        : {}),
    };
    commit(addActor(doc, item, frame?.id));
    select([item.id]);
    setName('');
    setQuery('');
    setTab('属性');
  };
  return (
    <div className="mobile-form">
      <div className="mobile-tabs">
        {['演员', '道具', '平台'].map((value) => (
          <button
            key={value}
            aria-label={'新建' + value}
            aria-pressed={kind === value}
            onClick={() => setKind(value)}
          >
            {value}
          </button>
        ))}
        <button onClick={props.onModels}>模型库</button>
      </div>
      <form
        className="mobile-inline"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <input
          aria-label={'新' + kind + '姓名'}
          placeholder={kind + '名称'}
          value={name}
          maxLength={50}
          onChange={(e) => setName(e.target.value)}
        />
        <button className="mobile-primary">
          <Plus size={17} />
          添加
        </button>
      </form>
      <div className="mobile-inline">
        <input
          type="search"
          aria-label="搜索演员和道具"
          placeholder="搜索姓名或编号"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button className="mobile-chip" aria-pressed={multi} onClick={() => setMulti(!multi)}>
          多选 {selected.length}
        </button>
        <button
          className="mobile-chip"
          onClick={() => {
            select(filtered.map((p) => p.id));
            setMulti(true);
          }}
        >
          全选
        </button>
      </div>
      <div className="mobile-actor-list">
        {filtered.map((p) => (
          <button
            key={p.id}
            className={selected.includes(p.id) ? 'active' : ''}
            aria-pressed={selected.includes(p.id)}
            onClick={() =>
              select(
                !multi
                  ? [p.id]
                  : selected.includes(p.id)
                  ? selected.filter((id) => id !== p.id)
                  : [...selected, p.id]
              )
            }
          >
            <i style={{ background: p.color, borderRadius: p.type === 'prop' ? 2 : undefined }} />
            <span>{p.name}</span>
            {locked.includes(p.id) ? <small>锁定</small> : !frame?.positions[p.id] && <small>离场</small>}
            {selected.includes(p.id) && <Check size={16} />}
          </button>
        ))}
      </div>
      <div className="mobile-tabs">
        {['属性', '分组', '备注'].map((value) => (
          <button key={value} aria-pressed={tab === value} onClick={() => setTab(value)}>
            {value}
          </button>
        ))}
      </div>
      {tab === '分组' ? (
        <Groups {...props} />
      ) : !actor ? (
        <p className="mobile-muted">添加或点选演员、道具后，可在这里编辑。</p>
      ) : tab === '备注' ? (
        <MobileNotes doc={doc} frame={frame} actor={actor} commit={commit} />
      ) : (
        <>
          <div className="mobile-inline">
            <strong>{actor.name}</strong>
            <label className="mobile-toggle">
              <input
                type="checkbox"
                checked={Boolean(actor.locked)}
                onChange={(e) => update({ locked: e.target.checked })}
              />
              锁定演员位置
            </label>
          </div>
          {locked.includes(actor.id) && (
            <p className="mobile-muted">已锁定。如有分组锁，请先在分组内解锁。</p>
          )}
          <fieldset disabled={locked.includes(actor.id)} className="mobile-form" key={actor.id}>
            <div className="mobile-fields">
              <label>
                姓名
                <input value={actor.name} maxLength={50} onChange={(e) => update({ name: e.target.value })} />
              </label>
              <label>
                编号
                <input
                  value={actor.label ?? ''}
                  maxLength={20}
                  onChange={(e) => update({ label: e.target.value })}
                />
              </label>
            </div>
            <div className="mobile-color-picker">
              {colors.map((color) => (
                <button
                  key={color}
                  aria-label={'演员颜色 ' + color}
                  aria-pressed={actor.color === color}
                  style={{ background: color }}
                  onClick={() => update({ color })}
                >
                  {actor.color === color && <Check size={16} />}
                </button>
              ))}
              <input
                type="color"
                aria-label="自定义颜色"
                value={actor.color}
                onChange={(e) => update({ color: e.target.value })}
              />
            </div>
            <div className="mobile-fields">
              <label>
                形状
                <select
                  value={actor.shape}
                  onChange={(e) => update({ shape: e.target.value as Performer['shape'] })}
                >
                  <option value="circle">圆形</option>
                  <option value="square">方形</option>
                  <option value="triangle">三角形</option>
                </select>
              </label>
              {frame && (
                <label>
                  舞台朝向 °
                  <MobileNumberInput
                    value={frame.rotations?.[actor.id] ?? actor.rotation ?? 0}
                    onValueChange={(v) =>
                      commit(
                        changeFrame(doc, frame.id, { rotations: { ...frame.rotations, [actor.id]: v % 360 } })
                      )
                    }
                  />
                </label>
              )}
            </div>
            {frame && pos && (
              <div className="mobile-fields">
                {(['x', 'y', 'z'] as const).map((key) => (
                  <label key={key}>
                    {{ x: '横向 %', y: '纵向 %', z: '离地 米' }[key]}
                    <MobileNumberInput
                      min={key === 'x' ? bounds.min : 0}
                      max={key === 'x' ? bounds.max : 100}
                      step={0.1}
                      value={Number((pos[key] ?? 0).toFixed(2))}
                      onValueChange={(v) =>
                        commit(moveActors(doc, frame.id, [{ id: actor.id, pos: { ...pos, [key]: v } }]))
                      }
                    />
                  </label>
                ))}
              </div>
            )}
            <div className="mobile-fields">
              {(['width', 'depth', 'height'] as const).map((key) => (
                <label key={key}>
                  {{ width: '宽', depth: '深', height: '高' }[key]}（米）
                  <MobileNumberInput
                    min={0.05}
                    max={100}
                    step={0.05}
                    value={getPerformerDimensions(actor)[key]}
                    onValueChange={(value) => {
                      if (!actor.modelAssetId || actor.modelAspectLocked === false)
                        return update({ [key]: value });
                      const ratio = value / (actor[key] || 1);
                      update({
                        width: (actor.width || 1) * ratio,
                        depth: (actor.depth || 1) * ratio,
                        height: (actor.height || 1) * ratio,
                      });
                    }}
                  />
                </label>
              ))}
            </div>
            {actor.modelAssetId && (
              <label className="mobile-toggle">
                <input
                  type="checkbox"
                  checked={actor.modelAspectLocked !== false}
                  onChange={(e) => update({ modelAspectLocked: e.target.checked })}
                />
                锁定模型比例
              </label>
            )}
            {isProp && (
              <>
                <label className="mobile-toggle">
                  <input
                    type="checkbox"
                    checked={actor.propCategory === 'platform'}
                    onChange={(e) => update({ propCategory: e.target.checked ? 'platform' : 'prop' })}
                  />
                  作为可站立平台
                </label>
                {actor.propCategory !== 'platform' && (
                  <label>
                    旋转支点
                    <select
                      value={actor.rotationPivot ?? 'center'}
                      onChange={(e) =>
                        update({ rotationPivot: e.target.value as Performer['rotationPivot'] })
                      }
                    >
                      <option value="left">左侧</option>
                      <option value="center">中心</option>
                      <option value="right">右侧</option>
                    </select>
                  </label>
                )}
                <label>
                  绑定演员
                  <select
                    value={actor.boundToId ?? ''}
                    onChange={(e) => update({ boundToId: e.target.value || undefined })}
                  >
                    <option value="">无</option>
                    {doc.performers
                      .filter((p) => p.type !== 'prop')
                      .map((p) => (
                        <option value={p.id} key={p.id}>
                          {p.name}
                        </option>
                      ))}
                  </select>
                </label>
              </>
            )}
          </fieldset>
          {batch.length > 1 && (
            <button
              className="mobile-secondary"
              onClick={() => {
                const { color, shape, width, height, depth } = actor;
                commit({
                  ...doc,
                  performers: doc.performers.map((p) =>
                    batch.includes(p) && (p.type === 'prop') === isProp
                      ? { ...p, color, shape, width, height, depth }
                      : p
                  ),
                });
              }}
            >
              将首项颜色、形状和尺寸应用到所选同类
            </button>
          )}
          <div className="mobile-action-grid">
            <button
              disabled={!frame || !batch.length}
              onClick={() => {
                if (!frame) return;
                const ids = batch.map((p) => p.id);
                if (!pos)
                  return commit({
                    ...doc,
                    frames: doc.frames.map((f) =>
                      f === frame
                        ? showPerformersInAllFrames(doc.frames, doc.performers, ids).find(
                            (item) => item.id === f.id
                          ) ?? f
                        : f
                    ),
                  });
                commit(
                  changeFrame(doc, frame.id, {
                    positions: Object.fromEntries(
                      Object.entries(frame.positions).filter(([id]) => !ids.includes(id))
                    ),
                  })
                );
              }}
            >
              {pos ? '本段离场' : '本段入场'}
            </button>
            <button
              disabled={!batch.length}
              onClick={() =>
                commit({
                  ...doc,
                  frames: showPerformersInAllFrames(
                    doc.frames,
                    doc.performers,
                    batch.map((p) => p.id)
                  ),
                })
              }
            >
              全场显示
            </button>
            <button disabled={!frame} onClick={() => props.onCopy(false)}>
              复制到剪贴板
            </button>
            <button disabled={!frame} onClick={() => props.onCopy(true)}>
              创建副本
            </button>
            <button
              disabled={!batch.length}
              onClick={() =>
                commit(
                  batch
                    .filter((p) => (p.type === 'prop') === isProp)
                    .reduce(
                      (d, p) =>
                        updateActor(d, p, {
                          type: isProp ? 'performer' : 'prop',
                          groupId: undefined,
                          propCategory: isProp ? undefined : 'prop',
                          boundToId: undefined,
                        }),
                      doc
                    )
                )
              }
            >
              转为{isProp ? '演员' : '道具'}
            </button>
            <button
              onClick={() =>
                commit({
                  ...doc,
                  performers: doc.performers.map((p) =>
                    selected.includes(p.id) ? { ...p, locked: !actor.locked } : p
                  ),
                })
              }
            >
              {actor.locked ? '解锁所选' : '锁定所选'}
            </button>
          </div>
          <button className="mobile-danger" disabled={!batch.length} onClick={props.onDelete}>
            <Trash2 size={17} />
            删除所选演员及道具
          </button>
        </>
      )}
    </div>
  );
}
