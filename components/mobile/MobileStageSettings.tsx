import React, { useRef, useState } from 'react';
import { ImagePlus, RotateCcw } from 'lucide-react';
import type { StageConfig } from '../../types';
import { getTotalStageWidth, getWingWidth } from '../../utils/coordinates';
import { calculateStageDimensionsFromImage } from '../../utils/stage-config';
import { normalizeStageGridSpacing } from '../../utils/stage-grid';
import { newId } from '../../mobile/project-store';
import { MobileNumberInput } from './MobileNumberInput';

export const defaultView = { grid: 1, snap: true, labels: true, arrows: false, scale: 1 };
type Props = {
  stage: StageConfig;
  view: typeof defaultView;
  setView: (view: typeof defaultView) => void;
  save: (patch: Partial<StageConfig>, file?: Record<string, Blob>) => void;
  reset: () => void;
};
export function MobileStageSettings({ stage, view, setView, save, reset }: Props) {
  const [tab, setTab] = useState('舞台');
  const [total, setTotal] = useState(getTotalStageWidth(stage));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const led = stage.ledContent;
  const selectMedia = async (file?: File) => {
    if (!file) return;
    setError('');
    setBusy(true);
    const image = file.type.startsWith('image/');
    const url = URL.createObjectURL(file);
    try {
      if (file.size > 48 * 1024 * 1024) throw new Error('单个素材请控制在 48 MB 内。');
      const background = tab === '底图';
      const path =
        'assets/' +
        (background ? 'stage-backgrounds/' : 'led/') +
        newId() +
        '-' +
        file.name.replace(/[^\p{L}\p{N}._-]/gu, '_');
      if (image) {
        const img = new Image();
        img.src = url;
        await img.decode();
        if (background) {
          const dims = calculateStageDimensionsFromImage(
            total,
            getWingWidth(stage),
            img.naturalWidth,
            img.naturalHeight
          );
          if (!dims || dims.depth > 1000) throw new Error('请检查总宽、侧台宽度与底图比例。');
          save(
            {
              ...dims,
              background: {
                value: path,
                opacity: 0.6,
                pixelWidth: img.naturalWidth,
                pixelHeight: img.naturalHeight,
              },
            },
            { [path]: file }
          );
          return;
        }
      } else if (background || !file.type.startsWith('video/')) throw new Error('请选择支持的图片或视频。');
      save({ ledContent: { value: path, type: image ? 'image' : 'video', loop: true } }, { [path]: file });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '素材无法读取，请更换文件');
    } finally {
      URL.revokeObjectURL(url);
      setBusy(false);
    }
  };
  const numeric = (key: keyof StageConfig, label: string, fallback: number, min = 0, max = 100) => (
    <label key={key}>
      {label}
      <MobileNumberInput
        step={0.1}
        min={min}
        max={max}
        value={Number(Number(stage[key] ?? fallback).toFixed(3))}
        onValueChange={(v) => save({ [key]: v })}
      />
    </label>
  );
  return (
    <fieldset className="mobile-form" disabled={busy}>
      <div className="mobile-tabs">
        {['舞台', '显示', '底图', 'LED'].map((name) => (
          <button
            key={name}
            aria-pressed={name === tab}
            onClick={() => {
              setTab(name);
              setTotal(getTotalStageWidth(stage));
              setError('');
            }}
          >
            {name}
          </button>
        ))}
      </div>
      {tab === '舞台' && (
        <>
          <div className="mobile-fields">
            {numeric('width', '宽度（米）', 14, 1)}
            {numeric('depth', '深度（米）', 8, 1)}
            {numeric('wingWidth', '侧台（米）', getWingWidth(stage))}
          </div>
          <label>
            网格间距（米）
            <MobileNumberInput
              min={0.1}
              max={2.5}
              step={0.1}
              value={view.grid}
              onValueChange={(v) => setView({ ...view, grid: normalizeStageGridSpacing(v) })}
            />
          </label>
          <label className="mobile-toggle">
            <input
              type="checkbox"
              checked={view.snap}
              onChange={(e) => setView({ ...view, snap: e.target.checked })}
            />
            松手吸附到 {view.grid} 米网格
          </label>
          <label className="mobile-toggle">
            <input
              type="checkbox"
              checked={stage.showStageLines !== false}
              onChange={(e) => save({ showStageLines: e.target.checked })}
            />
            显示舞台辅助线
          </label>
          <button className="mobile-secondary" onClick={reset}>
            <RotateCcw size={17} />
            适应屏幕
          </button>
        </>
      )}
      {tab === '显示' && (
        <>
          <label className="mobile-toggle">
            <input
              type="checkbox"
              checked={view.labels}
              onChange={(e) => setView({ ...view, labels: e.target.checked })}
            />
            显示演员姓名
          </label>
          <label className="mobile-toggle">
            <input
              type="checkbox"
              checked={view.arrows}
              onChange={(e) => setView({ ...view, arrows: e.target.checked })}
            />
            显示朝向箭头
          </label>
          <label>
            2D 人物大小 · {Math.round(view.scale * 100)}%
            <input
              type="range"
              value={view.scale}
              min={0.5}
              max={2}
              step={0.05}
              onChange={(e) => setView({ ...view, scale: Number(e.target.value) })}
            />
          </label>
          <div className="mobile-fields">
            {numeric('performerLabelFontSize', '演员字号', 10, 6, 32)}
            {numeric('propLabelFontSize', '道具字号', 8, 6, 32)}
          </div>
        </>
      )}
      {tab === '底图' && (
        <>
          <label>
            含两侧侧台的总宽（米）
            <MobileNumberInput value={total} min={1} max={500} step={0.5} onValueChange={setTotal} />
          </label>
          <p className="mobile-muted">
            选图后主舞台宽度为 {(total - 2 * getWingWidth(stage)).toFixed(2)} 米，深度按图片比例计算。
          </p>
          {stage.background && (
            <>
              <label>
                底图不透明度
                <MobileNumberInput
                  min={0}
                  max={1}
                  step={0.05}
                  value={stage.background.opacity}
                  onValueChange={(v) =>
                    stage.background && save({ background: { ...stage.background, opacity: v } })
                  }
                />
              </label>
              <button className="mobile-secondary" onClick={() => save({ background: undefined })}>
                移除底图
              </button>
            </>
          )}
        </>
      )}
      {tab === 'LED' && (
        <>
          <div className="mobile-fields">
            {numeric('ledWidth', '屏宽（米）', stage.width, 0.1)}
            {numeric('ledHeight', '屏高（米）', 6, 0.1)}
          </div>
          <div className="mobile-fields">
            {numeric('ledBottomHeight', '离地（米）', 0, 0, 30)}
            {numeric('ledDistanceFromBack', '距后沿（米）', 0, 0, stage.depth)}
          </div>
          <label className="mobile-toggle">
            <input
              type="color"
              value={led?.type === 'color' ? led.value : '#38bdf8'}
              onChange={(e) => save({ ledContent: { type: 'color', value: e.target.value } })}
            />
            选择纯色
          </label>
          {led?.type === 'video' && (
            <label className="mobile-toggle">
              <input
                type="checkbox"
                checked={led.loop !== false}
                onChange={(e) => save({ ledContent: { ...led, loop: e.target.checked } })}
              />
              循环视频
            </label>
          )}
          {led && led.type !== 'none' && (
            <button className="mobile-secondary" onClick={() => save({ ledContent: { type: 'none' } })}>
              清除屏幕内容
            </button>
          )}
        </>
      )}
      {(tab === '底图' || tab === 'LED') && (
        <>
          <input
            hidden
            ref={picker}
            aria-label="选择舞台素材"
            type="file"
            accept={tab === '底图' ? 'image/*' : 'image/*,video/*'}
            onChange={(e) => {
              void selectMedia(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          <button
            className="mobile-primary"
            disabled={tab === '底图' && total <= 2 * getWingWidth(stage)}
            onClick={() => picker.current?.click()}
          >
            <ImagePlus size={18} />
            {tab === '底图' ? '选择舞台底图' : '选择图片或视频'}
          </button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </fieldset>
  );
}
