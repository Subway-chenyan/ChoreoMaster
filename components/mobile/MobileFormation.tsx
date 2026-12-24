import React, { useState } from 'react';
import { ArrowDown, ArrowUp, ClipboardCopy, Trash2 } from 'lucide-react';
import type { Frame, ProjectDocument } from '../../types';
import { changeFormationDuration } from '../../mobile/editor-model';
import {
  applyLayout,
  changeFrame,
  presetTargets,
  reorderFormation,
  shapes,
  shiftStart,
  spacingWarnings,
} from '../../mobile/choreography';
import { isKeyframeFrame } from '../../utils/frame-keyframes';
import { MobileNumberInput } from './MobileNumberInput';
import { MobileTransition } from './MobileTransition';

type Props = {
  doc: ProjectDocument;
  frame: Frame;
  sorted: Frame[];
  selected: string[];
  commit: (next: ProjectDocument) => void;
  onClose: () => void;
  onDelete: () => void;
  onCopy: () => void;
  onAdd: () => void;
  onSelect: (ids: string[]) => void;
  initialTab?: string;
};

export function MobileFormation(props: Props) {
  const { doc, frame, sorted, selected, commit, onClose } = props;
  const [tab, setTab] = useState(props.initialTab ?? '队形');
  const [scale, setScale] = useState(0.8);
  const [distance, setDistance] = useState(0.8);
  const index = sorted.findIndex((f) => f.id === frame.id);
  const previous = sorted[index - 1],
    next = sorted[index + 1];
  const targets = presetTargets(doc, frame, selected);
  const patch = (values: Partial<Frame>) => commit(changeFrame(doc, frame.id, values));
  const layout = (shape: string) => {
    commit(applyLayout(doc, frame, selected, shape, scale));
    onClose();
  };
  const warnings = tab === '间距' ? spacingWarnings(doc, frame, distance) : [];
  return (
    <div className="mobile-form">
      <div className="mobile-tabs">
        {['队形', '排布', '转场', '间距'].map((name) => (
          <button key={name} aria-pressed={tab === name} onClick={() => setTab(name)}>
            {name}
          </button>
        ))}
      </div>
      {tab === '队形' && (
        <>
          <label>
            队形名称
            <input value={frame.name} maxLength={80} onChange={(e) => patch({ name: e.target.value })} />
          </label>
          <div className="mobile-fields">
            <label>
              开始时间（秒）
              <MobileNumberInput
                min={(previous ? previous.startTime + previous.duration : 0) / 1000}
                step={0.05}
                max={86400}
                value={frame.startTime / 1000}
                onValueChange={(value) => commit(shiftStart(doc, frame.id, value * 1000))}
              />
            </label>
            <label>
              保持时长（秒）
              <MobileNumberInput
                min={0.1}
                max={600}
                step={0.1}
                value={frame.duration / 1000}
                onValueChange={(value) => commit(changeFormationDuration(doc, frame.id, value * 1000))}
              />
            </label>
          </div>
          <p className="mobile-muted">
            {isKeyframeFrame(frame) ? '关键帧 · ' : ''}调整时间会平移后续队形，音乐标记保持原位。
          </p>
          <label>
            排练备注
            <textarea
              value={frame.notes ?? ''}
              rows={3}
              maxLength={4000}
              placeholder="谁领队、哪一拍转身、道具交给谁？"
              onChange={(e) => patch({ notes: e.target.value })}
            />
          </label>
          <div className="mobile-action-grid">
            <button disabled={!previous} onClick={() => commit(reorderFormation(doc, frame.id, -1))}>
              <ArrowUp size={16} />
              提前一位
            </button>
            <button disabled={!next} onClick={() => commit(reorderFormation(doc, frame.id, 1))}>
              <ArrowDown size={16} />
              后移一位
            </button>
          </div>
          <p className="mobile-muted">换序会清除不再相邻的转场，可撤销。</p>
          <button className="mobile-secondary" onClick={props.onAdd}>
            ＋ 沿用站位新建队形
          </button>
          <button className="mobile-secondary" onClick={props.onCopy}>
            <ClipboardCopy size={18} />
            复制到剪贴板
          </button>
          <button className="mobile-danger" disabled={sorted.length <= 1} onClick={props.onDelete}>
            <Trash2 size={17} />
            删除队形
          </button>
        </>
      )}
      {tab === '排布' && (
        <>
          <p className="mobile-muted">
            {selected.length ? '仅调整选中项' : '调整当前在场演员'} · {targets.length} 个可移动，跳过锁定项
          </p>
          <label>
            队形大小 · {Math.round(scale * 100)}%
            <input
              type="range"
              min={0.2}
              max={1}
              step={0.05}
              value={scale}
              onChange={(e) => setScale(Number(e.target.value))}
            />
          </label>
          <div className="mobile-action-grid mobile-presets">
            {Object.entries(shapes).map(([shape, name]) => {
              const sample = applyLayout(doc, frame, selected, shape, scale).frames.find(
                (f) => f.id === frame.id
              );
              return (
                <button key={shape} disabled={targets.length < 2} onClick={() => layout(shape)}>
                  <svg viewBox="0 0 100 64" aria-hidden="true">
                    {targets.slice(0, 100).map((p) => {
                      const pos = sample?.positions[p.id];
                      return (
                        pos && <circle key={p.id} cx={pos.x} cy={2 + pos.y * 0.6} r={2.8} fill={p.color} />
                      );
                    })}
                  </svg>
                  {name}
                </button>
              );
            })}
          </div>
          <div className="mobile-action-grid">
            {['横向对齐', '纵向对齐', '横向等距', '纵向等距', '左右镜像', '前后镜像'].map((name) => (
              <button
                key={name}
                disabled={targets.length < (name.endsWith('镜像') ? 1 : 2)}
                onClick={() => layout(name)}
              >
                {name}
              </button>
            ))}
          </div>
        </>
      )}
      {tab === '转场' &&
        (next ? (
          <MobileTransition doc={doc} from={frame} to={next} commit={commit} selected={selected} />
        ) : (
          <p className="mobile-muted">已到最后一个队形。先复制队形，再回到这里设置转场。</p>
        ))}
      {tab === '间距' && (
        <>
          <label>
            提醒距离（米）
            <MobileNumberInput min={0.1} max={10} step={0.1} value={distance} onValueChange={setDistance} />
          </label>
          <p className="mobile-muted">
            按当前队形的演员中心点计算，含高度差。
            {warnings.length
              ? '发现 ' + warnings.length + ' 对距离较近，点选后可微调。'
              : '没有低于提醒距离的演员。'}
          </p>
          {warnings.slice(0, 40).map((item) => (
            <button
              className="mobile-row"
              key={item.ids.join('/')}
              onClick={() => {
                props.onSelect(item.ids);
                onClose();
              }}
            >
              <span>{item.label}</span>
              <b>{item.distance.toFixed(2)} 米</b>
            </button>
          ))}
        </>
      )}
    </div>
  );
}
