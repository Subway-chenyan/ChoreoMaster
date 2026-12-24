import React, { useEffect, useRef, useState } from 'react';
import { Flag, Play, Trash2 } from 'lucide-react';
import type { AudioMarker, Frame, ProjectDocument } from '../../types';
import { newId } from '../../mobile/project-store';
import type { PlaybackRange } from '../../mobile/use-rehearsal-playback';
import { MobileNumberInput } from './MobileNumberInput';
import { timeLabel } from './MobileSequence';
import { captureFormation, shiftStart } from '../../mobile/choreography';

type Props = {
  doc: ProjectDocument;
  frames: Frame[];
  music?: Blob;
  time: number;
  duration: number;
  rate: number;
  range: PlaybackRange;
  looping: boolean;
  setLooping: (value: boolean) => void;
  setRate: (rate: number) => void;
  setRange: (range: PlaybackRange) => void;
  seek: (time: number) => void;
  commit: (doc: ProjectDocument) => void;
  onPlay: () => void;
  onEdit: (frame: Frame) => void;
};

function Waveform({ music, duration }: Pick<Props, 'music' | 'duration'>) {
  const [wave, setWave] = useState('');
  useEffect(() => {
    if (!music) return;
    let live = true;
    const decode = async () => {
      const context = new OfflineAudioContext(1, 1, 8000);
      const data = await context.decodeAudioData(await music.arrayBuffer());
      if (!live) return;
      const samples = data.getChannelData(0);
      const count = Math.min(2400, Math.ceil(data.duration * 12));
      const step = Math.ceil(samples.length / count);
      let path = '';
      for (let i = 0; i < samples.length; i += step) {
        let peak = 0;
        for (let j = i; j < Math.min(i + step, samples.length); j += 4)
          peak = Math.max(peak, Math.abs(samples[j]));
        const height = Math.max(1, Math.round(peak * 22));
        path +=
          'M' +
          Math.round((i * 1000000) / data.sampleRate / duration) +
          ' ' +
          (24 - height) +
          'v' +
          2 * height;
      }
      setWave(path);
    };
    void decode().catch(() => {
      if (live) setWave('');
    });
    return () => {
      live = false;
    };
  }, [music, duration]);
  return (
    <svg viewBox="0 0 1000 48" preserveAspectRatio="none" aria-hidden="true">
      <path d={wave || 'M0 24H1000'} stroke="#5eead4" strokeWidth="2" />
    </svg>
  );
}

export function MobileTimeline(props: Props) {
  const { doc, frames, time, duration, commit, range, seek } = props;
  const [zoom, setZoom] = useState(1);
  const [active, setActive] = useState('');
  const rail = useRef<HTMLDivElement>(null);
  const markers = [...(doc.audioMarkers ?? [])].sort((a, b) => a.timeMs - b.timeMs);
  const marker = markers.find((m) => m.id === active);
  const writeMarkers = (audioMarkers: AudioMarker[]) => commit({ ...doc, audioMarkers });
  const patch = (values: Partial<AudioMarker>) =>
    writeMarkers(markers.map((m) => (m === marker ? { ...m, ...values } : m)));
  const percent = (value: number) => (value / duration) * 100 + '%';
  useEffect(() => {
    const el = rail.current;
    if (el) el.scrollLeft = (time / duration) * el.scrollWidth - el.clientWidth / 2;
  }, [zoom, time, duration]);
  const [alignId, setAlignId] = useState('');
  const start =
    frames.find((f) => f.id === alignId) ?? frames.find((f) => f.startTime >= time) ?? frames.at(-1);
  const previous = frames[frames.findIndex((f) => f === start) - 1];
  const tooEarly = previous && marker && previous.startTime + previous.duration > marker.timeMs;
  const mayCapture = frames.every((f) => Math.abs(f.startTime - Math.round(time)) >= 100);
  const inGap = frames.some((f, i) => f.startTime + f.duration <= time && frames[i + 1]?.startTime > time);
  const valid = range.end > range.start && range.end <= duration;
  return (
    <div className="mobile-form">
      <div className="mobile-inline">
        <strong>
          {timeLabel(time)} / {timeLabel(duration)}
        </strong>
        <button className="mobile-chip" onClick={() => setZoom(zoom >= 8 ? 1 : zoom * 2)}>
          缩放 {zoom}×
        </button>
      </div>
      <div className="mobile-rail" ref={rail}>
        <div
          style={{ width: zoom * 100 + '%' }}
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            seek(Math.round(((e.clientX - rect.left) / rect.width) * duration));
          }}
        >
          <Waveform music={props.music} duration={duration} />
          {frames.map((f) => (
            <button
              key={f.id}
              style={{ left: percent(f.startTime), width: percent(f.duration) }}
              onClick={(e) => {
                e.stopPropagation();
                props.onEdit(f);
              }}
            >
              {f.name}
            </button>
          ))}
          {markers.map((m) => (
            <i key={m.id} style={{ left: percent(m.timeMs), background: m.color }} />
          ))}
          <i style={{ left: percent(time) }} />
        </div>
      </div>
      <div className="mobile-inline">
        <button className="mobile-chip" onClick={() => seek(time - 100)}>
          −0.1 秒
        </button>
        <MobileNumberInput
          aria-label="定位时间（秒）"
          value={Math.round(time) / 1000}
          min={0}
          max={duration / 1000}
          step={0.01}
          onValueChange={(v) => seek(v * 1000)}
        />
        <button className="mobile-chip" onClick={() => seek(time + 100)}>
          +0.1 秒
        </button>
      </div>
      <div className="mobile-tabs">
        {[0.5, 0.75, 1, 1.25, 1.5].map((rate) => (
          <button key={rate} aria-pressed={props.rate === rate} onClick={() => props.setRate(rate)}>
            {rate}×
          </button>
        ))}
      </div>
      <div className="mobile-fields">
        {(['start', 'end'] as const).map((key) => (
          <label key={key}>
            {key === 'start' ? '入点（秒）' : '出点（秒）'}
            <MobileNumberInput
              min={0}
              max={duration / 1000}
              step={0.05}
              value={range[key] / 1000}
              onValueChange={(v) => props.setRange({ ...range, [key]: Math.round(v * 1000) })}
            />
            <button
              className="mobile-chip"
              onClick={() => props.setRange({ ...range, [key]: Math.round(time) })}
            >
              取当前时间
            </button>
          </label>
        ))}
      </div>
      <div className="mobile-inline">
        <label className="mobile-toggle">
          <input
            type="checkbox"
            disabled={!valid}
            checked={valid && props.looping}
            onChange={(e) => props.setLooping(e.target.checked)}
          />
          区间循环
        </label>
        <button className="mobile-primary" disabled={!valid} onClick={props.onPlay}>
          <Play size={16} />
          开始排练
        </button>
      </div>
      <p className="mobile-muted">
        {valid ? '视频导出共用此区间。点波形定位，点队形块编辑。' : '出点应晚于入点，且不超过总时长。'}
      </p>
      <button
        className="mobile-secondary"
        onClick={() => {
          const id = newId();
          writeMarkers([
            ...markers,
            { id, timeMs: Math.round(time), color: '#fbbf24', label: '标记 ' + (markers.length + 1) },
          ]);
          setActive(id);
        }}
      >
        <Flag size={17} />
        在当前位置添加标记
      </button>
      <button
        className="mobile-secondary"
        disabled={!mayCapture}
        onClick={() => {
          const next = captureFormation(doc, time, newId());
          if (!next) return;
          commit(next.document);
          props.onEdit(next.frame);
        }}
      >
        按当前站位插入队形
      </button>
      <p className="mobile-muted">
        {!mayCapture
          ? '插入位置需距已有队形起点至少 0.1 秒。'
          : inGap
          ? '转场中插入会按当前走位创建关键帧，原有曲线将重置，可撤销。'
          : '插入后会拆分当前停留，后续队形时间不变。'}
      </p>
      {marker && (
        <div className="mobile-form mobile-inset">
          <div className="mobile-inline">
            <input
              type="color"
              aria-label="标记颜色"
              value={marker.color}
              onChange={(e) => patch({ color: e.target.value })}
            />
            <input
              aria-label="标记名称"
              maxLength={80}
              value={marker.label}
              onChange={(e) => patch({ label: e.target.value })}
            />
            <button
              className="mobile-icon"
              aria-label="删除标记"
              onClick={() => writeMarkers(markers.filter((m) => m !== marker))}
            >
              <Trash2 size={18} />
            </button>
          </div>
          <label>
            标记时间（秒）
            <MobileNumberInput
              min={0}
              max={86400}
              step={0.01}
              value={marker.timeMs / 1000}
              onValueChange={(v) => patch({ timeMs: Math.round(v * 1000) })}
            />
          </label>
          {start && (
            <label>
              对齐队形
              <select value={start.id} onChange={(e) => setAlignId(e.target.value)}>
                {frames.map((f, i) => (
                  <option key={f.id} value={f.id}>
                    {i + 1} · {f.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {tooEarly && <p className="mobile-muted">此拍点早于上一队形结束时间，请先缩短上一队形。</p>}
          {start && (
            <button
              className="mobile-chip"
              disabled={Boolean(tooEarly)}
              onClick={() => {
                const next = shiftStart(doc, start.id, marker.timeMs);
                commit(next);
                props.onEdit(next.frames.find((f) => f.id === start.id) ?? start);
              }}
            >
              将「{start.name}」对齐到标记
            </button>
          )}
        </div>
      )}
      {markers.map((m) => (
        <button
          className="mobile-row"
          key={m.id}
          onClick={() => {
            setActive(m.id);
            seek(m.timeMs);
          }}
        >
          <Flag size={16} color={m.color} />
          <span>{m.label}</span>
          <b>{timeLabel(m.timeMs)}</b>
        </button>
      ))}
    </div>
  );
}
