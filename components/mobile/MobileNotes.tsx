import React from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { Frame, NoteItem, Performer, PerformerNote, ProjectDocument } from '../../types';
import { newId } from '../../mobile/project-store';

export function MobileNotes({
  doc,
  frame,
  actor,
  commit,
}: {
  doc: ProjectDocument;
  frame?: Frame;
  actor: Performer;
  commit: (doc: ProjectDocument) => void;
}) {
  const notes = doc.performerNotes ?? [];
  const add = (frameId?: string) => {
    const now = Date.now();
    commit({
      ...doc,
      performerNotes: [
        ...notes,
        {
          id: newId(),
          performerId: actor.id,
          frameId,
          content: '',
          items: [],
          createdAt: now,
          updatedAt: now,
        },
      ],
    });
  };
  return (
    <>
      <div className="mobile-action-grid">
        <button onClick={() => add()}>＋ 全场备注</button>
        <button disabled={!frame} onClick={() => add(frame?.id)}>
          ＋ 本队形备注
        </button>
      </div>
      {notes
        .filter((n) => n.performerId === actor.id)
        .map((n) => {
          const update = (patch: Partial<PerformerNote>) =>
            commit({
              ...doc,
              performerNotes: notes.map((note) =>
                note === n ? { ...n, ...patch, updatedAt: Date.now() } : note
              ),
            });
          const items = n.items ?? [];
          const edit = (item: NoteItem, patch: Partial<NoteItem>) =>
            update({ items: items.map((i) => (i === item ? { ...item, ...patch } : i)) });
          return (
            <div className="mobile-form mobile-inset" key={n.id}>
              <div className="mobile-inline">
                <select
                  aria-label="备注所属队形"
                  value={n.frameId ?? ''}
                  onChange={(e) => update({ frameId: e.target.value || undefined })}
                >
                  <option value="">全场</option>
                  {doc.frames.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  ))}
                </select>
                <button
                  className="mobile-icon"
                  aria-label="删除个人备注"
                  onClick={() => commit({ ...doc, performerNotes: notes.filter((note) => note !== n) })}
                >
                  <Trash2 size={16} />
                </button>
              </div>
              <textarea
                aria-label="个人备注"
                placeholder="动作、出入场提示…"
                value={n.content}
                onChange={(e) => update({ content: e.target.value })}
              />
              {items.map((item) => (
                <div className="mobile-form" key={item.id}>
                  <div className="mobile-inline">
                    <select
                      aria-label="事项类型"
                      value={item.type}
                      onChange={(e) => edit(item, { type: e.target.value as NoteItem['type'] })}
                    >
                      <option value="carry">携带</option>
                      <option value="handoff">交接</option>
                      <option value="event">事件</option>
                    </select>
                    <input
                      aria-label="事项名称"
                      value={item.name}
                      onChange={(e) => edit(item, { name: e.target.value })}
                    />
                    <button
                      className="mobile-icon"
                      aria-label="删除事项"
                      onClick={() => update({ items: items.filter((i) => i !== item) })}
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                  <input
                    aria-label="事项说明"
                    placeholder="说明"
                    value={item.description ?? ''}
                    onChange={(e) => edit(item, { description: e.target.value })}
                  />
                  <select
                    aria-label="事项队形"
                    value={item.frameId ?? ''}
                    onChange={(e) => edit(item, { frameId: e.target.value || undefined })}
                  >
                    <option value="">不限队形</option>
                    {doc.frames.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
              <button
                className="mobile-secondary"
                onClick={() => update({ items: [...items, { id: newId(), name: '', type: 'carry' }] })}
              >
                <Plus size={16} />
                添加事项
              </button>
            </div>
          );
        })}
    </>
  );
}
