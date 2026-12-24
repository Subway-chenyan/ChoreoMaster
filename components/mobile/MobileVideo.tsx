import React, { useEffect, useRef, useState } from 'react';
import { useVideoExport } from '../../hooks/useVideoExport';
import type { ProjectDocument, ProjectModelAsset } from '../../types';
import type { PlaybackRange } from '../../mobile/use-rehearsal-playback';
import { shareProjectFile } from '../../mobile/native';
import { evaluateSceneStateAtTime } from '../../utils/transitions';
import { generateModelAssetTopThumbnail } from '../../utils/model-thumbnail';
import { MobileNumberInput } from './MobileNumberInput';
import type { defaultView } from './MobileStageSettings';

type Props = {
  doc: ProjectDocument;
  models: Record<string, ProjectModelAsset>;
  media: Record<string, string>;
  music?: Blob;
  view: typeof defaultView;
  range: PlaybackRange;
  duration: number;
  busy: boolean;
  run: (fn: () => Promise<void>) => Promise<void>;
  setRange: (value: PlaybackRange) => void;
};
type ExportOptions = Parameters<typeof useVideoExport>[0];
type Angle = ExportOptions['export2DView'] | ExportOptions['exportCameraAngle'];

export default function MobileVideo({
  doc,
  models,
  media,
  music,
  view,
  range,
  duration,
  busy,
  run,
  setRange,
}: Props) {
  const [angle, setAngle] = useState<Angle>('audience');
  const [resolution, setResolution] = useState<ExportOptions['exportResolution']>('720p');
  const [grid, setGrid] = useState(true);
  const [labels, setLabels] = useState(view.labels);
  const [progress, setProgress] = useState(0);
  const [notice, setNotice] = useState('');
  const [audio, setAudio] = useState<AudioBuffer | null>(null);
  const [useMusic, setUseMusic] = useState(Boolean(music));
  const audioContextRef = useRef<AudioContext | null>(null);
  const output = useRef<{ blob: Blob; name: string } | undefined>(undefined);
  useEffect(() => {
    if (!music) return;
    const ctx = new AudioContext();
    audioContextRef.current = ctx;
    void music
      .arrayBuffer()
      .then((bytes) => ctx.decodeAudioData(bytes))
      .then(setAudio)
      .catch(() => {
        if (ctx.state !== 'closed') setNotice('音乐解码失败。可关闭原声后导出静音视频。');
      });
    return () => {
      void ctx.close();
    };
  }, [music]);
  const is2D = angle === 'audience' || angle === 'rehearsal';
  const { handleExportVideo2D, handleExportVideo3D } = useVideoExport({
    mobile: true,
    inPointMs: range.start,
    outPointMs: range.end,
    exportResolution: resolution,
    export2DView: is2D ? angle : 'audience',
    exportCameraAngle: is2D ? 'judge' : angle,
    exportIncludeGrid: grid,
    exportIncludeLabels: labels,
    showDirectionArrows: view.arrows,
    gridScale: view.grid,
    audioBuffer: useMusic ? audio : null,
    audioContextRef,
    stageConfig: doc.stageConfig,
    performers: doc.performers,
    modelAssets: models,
    mediaCache: media,
    modelFloorplanPreviewUrls: {},
    getOrCreateModelFloorplanPreview: generateModelAssetTopThumbnail,
    computeSceneStateAtTime: (t) =>
      evaluateSceneStateAtTime(t, doc.frames, doc.performers, doc.transitions ?? []),
    setExportProgress: setProgress,
    setIsExporting: (active) => {
      if (active) setProgress(0);
    },
    setProjectMessages: (messages) => setNotice(messages.join(' ')),
    downloadBlob: (blob, name) => {
      output.current = { blob, name };
    },
  });
  const deliver = async () => {
    const result = output.current;
    if (!result?.blob.size) return;
    output.current = undefined;
    await shareProjectFile(
      result.blob,
      doc.name + '-' + angle,
      result.name.endsWith('.mp4') ? 'mp4' : 'webm'
    );
    setNotice('视频已交给系统分享或下载。');
  };
  const valid = range.start >= 0 && range.end > range.start && range.end <= Math.round(duration);
  return (
    <fieldset className="mobile-form" disabled={busy}>
      <label>
        导出视角
        <select value={angle} onChange={(e) => setAngle(e.target.value as Angle)}>
          <option value="audience">2D · 观众视角</option>
          <option value="rehearsal">2D · 演员排练视角</option>
          <option value="judge">3D · 评委视角</option>
          <option value="overhead">3D · 高位俯视</option>
          <option value="rear-overhead">3D · 后方俯视</option>
        </select>
      </label>
      <label>
        分辨率
        <select
          value={resolution}
          onChange={(e) => setResolution(e.target.value as ExportOptions['exportResolution'])}
        >
          <option value="720p">720p · 手机推荐</option>
          <option value="1080p">1080p</option>
          <option value="2k">2K</option>
          <option value="4k">4K</option>
        </select>
      </label>
      <div className="mobile-fields">
        {(['start', 'end'] as const).map((key) => (
          <label key={key}>
            {key === 'start' ? '入点（秒）' : '出点（秒）'}
            <MobileNumberInput
              min={0}
              max={Math.round(duration) / 1000}
              step={0.1}
              value={range[key] / 1000}
              onValueChange={(v) => setRange({ ...range, [key]: Math.round(v * 1000) })}
            />
          </label>
        ))}
      </div>
      <button className="mobile-chip" onClick={() => setRange({ start: 0, end: Math.round(duration) })}>
        使用全片时长
      </button>
      <div className="mobile-inline">
        <label className="mobile-toggle">
          <input type="checkbox" checked={grid} onChange={(e) => setGrid(e.target.checked)} />
          网格
        </label>
        <label className="mobile-toggle">
          <input type="checkbox" checked={labels} onChange={(e) => setLabels(e.target.checked)} />
          名称
        </label>
        {music && (
          <label className="mobile-toggle">
            <input type="checkbox" checked={useMusic} onChange={(e) => setUseMusic(e.target.checked)} />
            原声
          </label>
        )}
      </div>
      <p className="mobile-muted">
        {valid
          ? '优先导出 MP4，设备不支持时使用实时录制。请保持前台，长视频建议分段导出。'
          : '出点应晚于入点。'}
      </p>
      <button
        className="mobile-primary"
        disabled={!valid || (useMusic && !audio)}
        onClick={() =>
          void run(async () => {
            setNotice('');
            if (useMusic) await audioContextRef.current?.resume();
            await (is2D ? handleExportVideo2D() : handleExportVideo3D());
            await deliver();
          })
        }
      >
        {busy
          ? '导出中 ' + Math.round(progress * 100) + '%'
          : useMusic && !audio
          ? '准备原声…'
          : '导出并分享视频'}
      </button>
      {notice && (
        <p role="status" className="mobile-muted">
          {notice}
        </p>
      )}
    </fieldset>
  );
}
