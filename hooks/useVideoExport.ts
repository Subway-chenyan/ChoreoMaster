import { useCallback } from 'react';
import type { Performer, ProjectModelAsset, StageConfig } from '../types';
import { STAGE_ASPECT_RATIO } from '../constants';
import { createOfflineScene, preloadLEDVideo, preloadStageBackground, type CameraAngle } from '../utils/OfflineRenderer3D';
import { getTotalStageWidth, getWingWidth, stageXToViewPercent } from '../utils/coordinates';
import { buildPlatformOccupancy, isPlatformProp } from '../utils/platforms';
import { getModelTopPreviewScale } from '../utils/model-preview-layout';
import { createCenteredStageGridMarks, formatStageGridLabel, shouldShowStageGridLabels, STAGE_THIRD_POSITIONS } from '../utils/stage-grid';
import type { evaluateSceneStateAtTime } from '../utils/transitions';
import { getPropCenterFromAnchor } from '../utils/prop-pivot';
import { getPerformerDimensions, getStageLabelFontSize } from '../electron/stage-defaults';
import { getLedStageYPercent, resolveStageBackgroundUrl } from '../utils/stage-config';
import { createDesktopBinaryExportStream, type DesktopBinaryExportStream } from '../utils/desktop-binary-export';
import { createThrottledProgressReporter } from '../utils/export-progress';
import { getModelAssetDefaultColor } from '../utils/model-runtime';

export type Export2DView = 'audience' | 'rehearsal';

const tintedFloorplanCache = new Map<string, HTMLCanvasElement>();

/** 道具颜色被修改后，2D 导出用同色覆盖模型俯视图轮廓（source-in 只保留轮廓像素）。 */
function getTintedModelFloorplan(
  asset: ProjectModelAsset,
  image: HTMLImageElement,
  color: string,
): HTMLCanvasElement {
  const key = `${asset.id}:${asset.contentHash}:${color.toLowerCase()}`;
  const cached = tintedFloorplanCache.get(key);
  if (cached) return cached;
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth || image.width || 1;
  canvas.height = image.naturalHeight || image.height || 1;
  const context = canvas.getContext('2d');
  if (context) {
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    context.globalCompositeOperation = 'source-in';
    context.fillStyle = color;
    context.fillRect(0, 0, canvas.width, canvas.height);
  }
  tintedFloorplanCache.set(key, canvas);
  return canvas;
}

const getSupportedVideoEncoderConfig = async (
  width: number,
  height: number,
  fps: number,
  bitrate: number,
): Promise<VideoEncoderConfig | null> => {
  const level = width >= 3840 ? '33' : width >= 2560 ? '32' : '28';
  const configs: VideoEncoderConfig[] = [
    {
      codec: `avc1.4200${level}`,
      width,
      height,
      bitrate,
      framerate: fps,
    },
    {
      codec: `avc1.6400${level}`,
      width,
      height,
      bitrate,
      bitrateMode: 'constant',
      framerate: fps,
    },
  ];

  for (const config of configs) {
    try {
      const support = await VideoEncoder.isConfigSupported(config);
      if (support.supported) return support.config;
    } catch (error) {
      console.warn('Video encoder configuration probe failed:', error);
    }
  }

  return null;
};

type MediaRecorderExportFormat = {
  mimeType: string;
  extension: 'mp4' | 'webm';
  description: string;
};

const MEDIA_RECORDER_EXPORT_FORMATS: MediaRecorderExportFormat[] = [
  {
    mimeType: 'video/mp4;codecs=avc1.42001E,mp4a.40.2',
    extension: 'mp4',
    description: 'MP4 video',
  },
  {
    mimeType: 'video/mp4;codecs=avc1.42001E',
    extension: 'mp4',
    description: 'MP4 video',
  },
  {
    mimeType: 'video/mp4',
    extension: 'mp4',
    description: 'MP4 video',
  },
  {
    mimeType: 'video/webm;codecs=vp9,opus',
    extension: 'webm',
    description: 'WebM video',
  },
  {
    mimeType: 'video/webm;codecs=vp8,opus',
    extension: 'webm',
    description: 'WebM video',
  },
  {
    mimeType: 'video/webm',
    extension: 'webm',
    description: 'WebM video',
  },
];

const getMediaRecorderExportFormats = (): MediaRecorderExportFormat[] => {
  const supportedFormats = MEDIA_RECORDER_EXPORT_FORMATS.filter(({ mimeType }) => MediaRecorder.isTypeSupported(mimeType));
  return supportedFormats.length > 0
    ? supportedFormats
    : [MEDIA_RECORDER_EXPORT_FORMATS[MEDIA_RECORDER_EXPORT_FORMATS.length - 1]];
};

const getMediaRecorderExportFormat = (): MediaRecorderExportFormat => {
  return getMediaRecorderExportFormats()[0];
};

type StartedMediaRecorder = {
  recorder: MediaRecorder;
  format: MediaRecorderExportFormat;
};

const startMediaRecorderWithFallback = (
  stream: MediaStream,
  formats: MediaRecorderExportFormat[],
  timesliceMs: number,
): StartedMediaRecorder => {
  let lastError: unknown = null;
  const bitrateOptions: Array<number | undefined> = [5_000_000, 2_500_000, undefined];

  for (const format of formats) {
    for (const videoBitsPerSecond of bitrateOptions) {
      try {
        const options: MediaRecorderOptions = videoBitsPerSecond == null
          ? { mimeType: format.mimeType }
          : { mimeType: format.mimeType, videoBitsPerSecond };
        const recorder = new MediaRecorder(stream, options);
        recorder.start(timesliceMs);
        return { recorder, format };
      } catch (error) {
        lastError = error;
        console.warn('MediaRecorder configuration failed:', { mimeType: format.mimeType, videoBitsPerSecond, error });
      }
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error('MediaRecorder 没有可用的录制编码配置');
};

// 两端共享绘制、编码和实时录制回退。文件交付由各平台提供。
export function useVideoExport({
  inPointMs, outPointMs, exportResolution, export2DView, exportCameraAngle, exportIncludeGrid,
  exportIncludeLabels, showDirectionArrows, gridScale, audioBuffer, audioContextRef, stageConfig, performers,
  modelAssets, modelFloorplanPreviewUrls, mediaCache, computeSceneStateAtTime, getOrCreateModelFloorplanPreview,
  setExportProgress, setIsExporting, setProjectMessages, downloadBlob, mobile = false,
}: {
  inPointMs: number | null;
  outPointMs: number | null;
  exportResolution: '720p' | '1080p' | '2k' | '4k';
  export2DView: Export2DView;
  exportCameraAngle: CameraAngle;
  exportIncludeGrid: boolean;
  exportIncludeLabels: boolean;
  showDirectionArrows: boolean;
  gridScale: number;
  audioBuffer: AudioBuffer | null;
  audioContextRef: { current: AudioContext | null };
  stageConfig: StageConfig;
  performers: Performer[];
  modelAssets: Record<string, ProjectModelAsset>;
  modelFloorplanPreviewUrls: Record<string, string>;
  mediaCache: Record<string, string>;
  computeSceneStateAtTime: (time: number) => ReturnType<typeof evaluateSceneStateAtTime>;
  getOrCreateModelFloorplanPreview: (asset: ProjectModelAsset) => Promise<string>;
  setExportProgress: (value: number) => void;
  setIsExporting: (active: boolean) => void;
  setProjectMessages: (messages: string[]) => void;
  downloadBlob: (blob: Blob, name: string) => void;
  mobile?: boolean;
}) {
  const withTimeout = useCallback(async <T,>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> => {
    return new Promise<T>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error(`${label} 超时`)), timeoutMs);
      promise.then(
        (value) => {
          window.clearTimeout(timer);
          resolve(value);
        },
        (error) => {
          window.clearTimeout(timer);
          reject(error);
        }
      );
    });
  }, []);

  const getExportVideoTime = useCallback((video: HTMLVideoElement, timelineTimeSec: number, shouldLoop: boolean) => {
    const duration = video.duration;
    if (!Number.isFinite(duration) || duration <= 0) return Math.max(0, timelineTimeSec);
    if (shouldLoop) return timelineTimeSec % duration;
    return Math.min(Math.max(0, timelineTimeSec), Math.max(0, duration - 0.001));
  }, []);

  const create2DExportLedRenderer = useCallback(async () => {
    const ledContent = stageConfig.ledContent;
    if (!ledContent || ledContent.type === 'none' || !ledContent.value) {
      return null;
    }

    if (ledContent.type === 'color') {
      return {
        draw: async (ctx: CanvasRenderingContext2D, x: number, y: number, width: number, height: number) => {
          ctx.fillStyle = ledContent.value!;
          ctx.fillRect(x, y, width, height);
        },
        dispose: () => {},
      };
    }

    const assetUrl = mediaCache[ledContent.value];
    if (!assetUrl) return null;

    if (ledContent.type === 'image') {
      const image = new Image();
      await new Promise<void>((resolve, reject) => {
        image.onload = () => resolve();
        image.onerror = reject;
        image.src = assetUrl;
      });
      return {
        draw: async (ctx: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, _timeMs: number, rotate180?: boolean) => {
          ctx.save();
          if (rotate180) {
            ctx.translate(x * 2 + width, y * 2 + height);
            ctx.scale(-1, -1);
          }
          ctx.drawImage(image, x, y, width, height);
          ctx.restore();
        },
        dispose: () => {},
      };
    }

    if (ledContent.type === 'video') {
      const video = document.createElement('video');
      video.crossOrigin = 'anonymous';
      video.src = assetUrl;
      video.loop = ledContent.loop ?? true;
      video.muted = true;
      video.playsInline = true;
      video.preload = 'auto';

      await new Promise<void>((resolve) => {
        const onReady = () => {
          video.removeEventListener('loadedmetadata', onReady);
          video.removeEventListener('loadeddata', onReady);
          resolve();
        };
        video.addEventListener('loadedmetadata', onReady, { once: true });
        video.addEventListener('loadeddata', onReady, { once: true });
        window.setTimeout(resolve, 3000);
        video.load();
      });

      return {
        draw: async (ctx: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, timeMs: number, rotate180?: boolean) => {
          if (video.readyState < HTMLMediaElement.HAVE_METADATA) return;
          const desired = getExportVideoTime(video, timeMs / 1000, video.loop);
          if (Math.abs(video.currentTime - desired) > 0.03) {
            await new Promise<void>((resolve) => {
              const onSeeked = () => {
                video.removeEventListener('seeked', onSeeked);
                resolve();
              };
              video.addEventListener('seeked', onSeeked, { once: true });
              window.setTimeout(() => {
                video.removeEventListener('seeked', onSeeked);
                resolve();
              }, 250);
              try {
                video.currentTime = desired;
              } catch {
                resolve();
              }
            });
          }
          if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
            ctx.save();
            if (rotate180) {
              ctx.translate(x * 2 + width, y * 2 + height);
              ctx.scale(-1, -1);
            }
            ctx.drawImage(video, x, y, width, height);
            ctx.restore();
          }
        },
        dispose: () => {
          video.pause();
          video.removeAttribute('src');
          video.load();
        },
      };
    }

    return null;
  }, [getExportVideoTime, mediaCache, stageConfig.ledContent]);

  const create2DExportStageBackground = useCallback(async (): Promise<HTMLImageElement | null> => {
    const url = resolveStageBackgroundUrl(stageConfig, mediaCache);
    if (!url) return null;
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error('舞台底图加载失败'));
      image.src = url;
    });
    return image;
  }, [mediaCache, stageConfig]);

  const create2DExportModelFloorplans = useCallback(async (): Promise<Record<string, HTMLImageElement>> => {
    const images: Record<string, HTMLImageElement> = {};
    await Promise.all(Object.values(modelAssets).map(async (asset) => {
      let url = modelFloorplanPreviewUrls[asset.id]
        ?? (asset.floorplanVersion === 1 ? asset.floorplan?.runtimeUrl : undefined);
      if (!url) {
        try {
          url = await getOrCreateModelFloorplanPreview(asset);
        } catch (error) {
          console.warn('2D 导出模型俯视图生成失败，将使用颜色占位：', error);
          return;
        }
      }
      const image = new Image();
      try {
        await new Promise<void>((resolve, reject) => {
          image.onload = () => resolve();
          image.onerror = () => reject(new Error(`${asset.name} 的模型俯视图加载失败`));
          image.src = url;
        });
        images[asset.id] = image;
      } catch (error) {
        console.warn('2D 导出模型俯视图加载失败，将使用颜色占位：', error);
      }
    }));
    return images;
  }, [getOrCreateModelFloorplanPreview, modelAssets, modelFloorplanPreviewUrls]);

  const renderFrameToCanvas = async (
    canvas: HTMLCanvasElement,
    timeMs: number,
    opts?: {
      includeLabels?: boolean;
      includeGrid?: boolean;
      bgColor?: string;
      stageBackgroundImage?: HTMLImageElement | null;
      modelFloorplanImages?: Record<string, HTMLImageElement>;
      ledRenderer?: { draw: (ctx: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, timeMs: number, rotate180?: boolean) => Promise<void> | void } | null;
      view?: Export2DView;
    }
  ) => {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const includeLabels = opts?.includeLabels ?? true;
    const includeGrid = opts?.includeGrid ?? true;
    const bgColor = opts?.bgColor ?? '#1f2937';
    const isRehearsalView = opts?.view === 'rehearsal';
    const w = canvas.width;
    const h = canvas.height;
    const scale = w / 1280; // baseline: 1280px wide
    const stageW = stageConfig.width || 20;
    const stageD = stageConfig.depth || stageW / STAGE_ASPECT_RATIO;
    const totalStageW = getTotalStageWidth(stageConfig);
    const stageAspect = totalStageW / stageD;
    let renderW = w;
    let renderH = renderW / stageAspect;
    if (renderH > h) {
      renderH = h;
      renderW = renderH * stageAspect;
    }
    const renderX = (w - renderW) / 2;
    const renderY = (h - renderH) / 2;
    const mapStageXRatio = (ratio: number) => renderX + (isRehearsalView ? 1 - ratio : ratio) * renderW;
    const mapStageXPercent = (percent: number) => mapStageXRatio(percent / 100);
    const mainEdgeA = mapStageXPercent(stageXToViewPercent(0, stageConfig));
    const mainEdgeB = mapStageXPercent(stageXToViewPercent(100, stageConfig));
    const leftMainEdge = Math.min(mainEdgeA, mainEdgeB);
    const rightMainEdge = Math.max(mainEdgeA, mainEdgeB);
    const mapStageYRatio = (ratio: number) => renderY + (isRehearsalView ? 1 - ratio : ratio) * renderH;
    const mapStageYPercent = (percent: number) => mapStageYRatio(percent / 100);

    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = bgColor;
    ctx.fillRect(renderX, renderY, renderW, renderH);
    if (opts?.stageBackgroundImage) {
      ctx.save();
      ctx.globalAlpha = stageConfig.background?.opacity ?? 0.5;
      if (isRehearsalView) {
        ctx.translate(renderX * 2 + renderW, renderY * 2 + renderH);
        ctx.scale(-1, -1);
      }
      ctx.drawImage(opts.stageBackgroundImage, renderX, renderY, renderW, renderH);
      ctx.restore();
    }
    if (opts?.ledRenderer) {
      await opts.ledRenderer.draw(ctx, leftMainEdge, renderY, rightMainEdge - leftMainEdge, renderH, timeMs, isRehearsalView);
    }
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = scale;
    ctx.strokeRect(renderX + 0.5, renderY + 0.5, renderW - 1, renderH - 1);

    if (includeGrid) {
      const gridMarks = createCenteredStageGridMarks(totalStageW, gridScale);
      const depthGridMarks = createCenteredStageGridMarks(stageD, gridScale);
      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = scale;
      gridMarks.forEach((mark) => {
        const gx = mapStageXRatio(mark.positionRatio);
        ctx.globalAlpha = mark.offsetMeters === 0 ? 0.55 : 0.2;
        ctx.lineWidth = (mark.offsetMeters === 0 ? 1.5 : 1) * scale;
        ctx.beginPath(); ctx.moveTo(gx, renderY); ctx.lineTo(gx, renderY + renderH); ctx.stroke();
      });
      depthGridMarks.forEach((mark) => {
        const gy = mapStageYRatio(mark.positionRatio);
        ctx.globalAlpha = mark.offsetMeters === 0 ? 0.55 : 0.2;
        ctx.lineWidth = (mark.offsetMeters === 0 ? 1.5 : 1) * scale;
        ctx.beginPath(); ctx.moveTo(renderX, gy); ctx.lineTo(renderX + renderW, gy); ctx.stroke();
      });
      ctx.strokeStyle = '#38bdf8';
      ctx.globalAlpha = 0.72;
      ctx.lineWidth = 2.5 * scale;
      if (stageConfig.showStageLines !== false) STAGE_THIRD_POSITIONS.forEach((position) => {
        const gy = mapStageYRatio(position);
        ctx.beginPath(); ctx.moveTo(renderX, gy); ctx.lineTo(renderX + renderW, gy); ctx.stroke();
      });
      ctx.globalAlpha = 1;
    }

    const sceneState = computeSceneStateAtTime(timeMs);
    const hiddenGroupIds = sceneState.hiddenGroupIds;
    const positions = sceneState.positions;
    const rotations = sceneState.rotations;
    const platformOccupancy = buildPlatformOccupancy(performers, positions, stageConfig, modelAssets);

    ctx.fillStyle = 'rgba(2,6,23,0.55)';
    ctx.fillRect(renderX, renderY, leftMainEdge - renderX, renderH);
    ctx.fillRect(rightMainEdge, renderY, renderX + renderW - rightMainEdge, renderH);
    if (stageConfig.showStageLines !== false) {
      ctx.strokeStyle = 'rgba(245,158,11,0.8)';
      ctx.lineWidth = Math.max(2, 2 * scale);
      ctx.setLineDash([8 * scale, 6 * scale]);
      ctx.beginPath();
      ctx.moveTo(leftMainEdge, renderY);
      ctx.lineTo(leftMainEdge, renderY + renderH);
      ctx.moveTo(rightMainEdge, renderY);
      ctx.lineTo(rightMainEdge, renderY + renderH);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    const ledWidth = Math.min(renderW, ((stageConfig.ledWidth ?? stageConfig.width) / totalStageW) * renderW);
    const ledY = mapStageYPercent(getLedStageYPercent(stageConfig));
    ctx.strokeStyle = 'rgba(232,121,249,0.95)';
    ctx.lineWidth = Math.max(2, 2 * scale);
    ctx.setLineDash([6 * scale, 4 * scale]);
    ctx.beginPath();
    ctx.moveTo(renderX + (renderW - ledWidth) / 2, ledY);
    ctx.lineTo(renderX + (renderW + ledWidth) / 2, ledY);
    ctx.stroke();
    ctx.setLineDash([]);

    if (getWingWidth(stageConfig) > 0) {
      ctx.fillStyle = 'rgba(252,211,77,0.8)';
      ctx.font = `${Math.round(11 * scale)}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText('左备场区', mapStageXRatio((stageXToViewPercent(0, stageConfig) / 100) / 2), renderY + 10 * scale);
      ctx.fillText('右备场区', mapStageXRatio((1 + stageXToViewPercent(100, stageConfig) / 100) / 2), renderY + 10 * scale);
    }

    const drawDirectionArrow = (size: number) => {
      const arrowSize = size * 1.35;
      ctx.save();
      ctx.strokeStyle = '#ffffff';
      ctx.fillStyle = '#ffffff';
      ctx.lineWidth = Math.max(4, 3 * scale);
      ctx.lineCap = 'round';
      ctx.shadowColor = 'rgba(0,0,0,0.95)';
      ctx.shadowBlur = 4 * scale;
      ctx.shadowOffsetY = 1.5 * scale;
      ctx.beginPath();
      ctx.moveTo(0, -arrowSize * 0.22);
      ctx.lineTo(0, arrowSize * 0.38);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, arrowSize * 0.55);
      ctx.lineTo(-arrowSize * 0.22, arrowSize * 0.22);
      ctx.lineTo(arrowSize * 0.22, arrowSize * 0.22);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    };

    // Draw props first, then actors, so occupied platforms stay visually below actors in 2D exports.
    [...performers]
      .sort((a, b) => {
        const aRank = isPlatformProp(a) ? 0 : a.type === 'prop' ? 1 : 2;
        const bRank = isPlatformProp(b) ? 0 : b.type === 'prop' ? 1 : 2;
        return aRank - bRank;
      })
      .forEach(p => {
      if (p.groupId && hiddenGroupIds.includes(p.groupId)) return;
      const pos = positions[p.id];
      if (!pos) return;
      const rotation = rotations[p.id] ?? p.rotation ?? 0;
      const renderPosition = p.type === 'prop'
        ? getPropCenterFromAnchor(pos, rotation, p, stageConfig)
        : pos;
      const cx = mapStageXPercent(stageXToViewPercent(renderPosition.x, stageConfig));
      const cy = mapStageYPercent(renderPosition.y);
      const dimensions = getPerformerDimensions(p);
      const labelFontSize = getStageLabelFontSize(
        p,
        stageConfig.performerLabelFontSize,
        stageConfig.propLabelFontSize,
      );

      if (p.type === 'prop') {
        const modelAsset = p.modelAssetId ? modelAssets[p.modelAssetId] : undefined;
        const floorplanImage = modelAsset ? opts?.modelFloorplanImages?.[modelAsset.id] : undefined;
        const propLift = platformOccupancy.entityLiftById[p.id] ?? 0;
        const propW = dimensions.width / totalStageW * renderW;
        const propD = dimensions.depth / stageD * renderH;
        const rot = rotation * Math.PI / 180;

        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(isRehearsalView ? rot + Math.PI : rot);

        const assetFootprint = floorplanImage ? undefined : modelAsset?.footprints[0];
        if (assetFootprint && assetFootprint.length >= 3) {
          ctx.beginPath();
          assetFootprint.forEach((point, index) => {
            const px = point.x / modelAsset.intrinsicSize.width * propW;
            const py = point.y / modelAsset.intrinsicSize.depth * propD;
            if (index === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
          });
          ctx.closePath();
          ctx.clip();
        }

        if (floorplanImage && modelAsset) {
          const previewScale = getModelTopPreviewScale(
            modelAsset.intrinsicSize.width,
            modelAsset.intrinsicSize.depth,
          );
          const imageWidth = propW * previewScale.width;
          const imageHeight = propD * previewScale.height;
          const defaultColor = getModelAssetDefaultColor(modelAsset);
          const isColorOverridden = !!defaultColor
            && defaultColor.toLowerCase() !== (p.color || '').toLowerCase();
          const drawnImage = isColorOverridden
            ? getTintedModelFloorplan(modelAsset, floorplanImage, p.color)
            : floorplanImage;
          ctx.save();
          if (isRehearsalView) ctx.scale(1, -1);
          ctx.drawImage(
            drawnImage,
            -imageWidth / 2,
            -imageHeight / 2,
            imageWidth,
            imageHeight,
          );
          ctx.restore();
        } else {
          ctx.fillStyle = p.color;
          ctx.fillRect(-propW / 2, -propD / 2, propW, propD);
        }

        ctx.strokeStyle = 'rgba(255,255,255,0.3)';
        ctx.lineWidth = scale;
        ctx.strokeRect(-propW / 2, -propD / 2, propW, propD);
        if (showDirectionArrows) {
          drawDirectionArrow(Math.max(18 * scale, Math.min(propW, propD)));
        }

        ctx.restore();

        if (includeLabels) {
          ctx.fillStyle = '#ffffff';
          ctx.font = `${Math.round(labelFontSize * scale)}px sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'top';
          ctx.fillText(p.name, cx, cy + propD / 2 + 4 * scale - propLift * scale * 2);
        }
      } else {
        const performerLift = platformOccupancy.entityLiftById[p.id] ?? 0;
        const rot = rotation * Math.PI / 180;
        const performerW = Math.max(dimensions.width / totalStageW * renderW, 18 * scale);
        const performerD = Math.max(dimensions.depth / stageD * renderH, 18 * scale);
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(isRehearsalView ? rot + Math.PI : rot);
        ctx.fillStyle = p.color;
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2 * scale;
        if (p.shape === 'circle') {
          ctx.beginPath();
          ctx.ellipse(0, 0, performerW / 2, performerD / 2, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        } else if (p.shape === 'square') {
          ctx.fillRect(-performerW / 2, -performerD / 2, performerW, performerD);
          ctx.strokeRect(-performerW / 2, -performerD / 2, performerW, performerD);
        } else {
          ctx.beginPath();
          ctx.moveTo(0, -performerD / 2);
          ctx.lineTo(performerW / 2, performerD / 2);
          ctx.lineTo(-performerW / 2, performerD / 2);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        }
        if (showDirectionArrows) {
          drawDirectionArrow(Math.max(performerW, performerD));
        }
        ctx.restore();
        if (includeLabels) {
          ctx.fillStyle = '#ffffff';
          ctx.font = `${Math.round(labelFontSize * scale)}px sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'top';
          ctx.fillText(p.name, cx, cy + performerD / 2 + 4 * scale - performerLift * scale * 2);
        }
      }
    });

    const rulerHeight = 28 * scale;
    const rulerY = isRehearsalView ? renderY : renderY + renderH - rulerHeight;
    ctx.fillStyle = 'rgba(2,6,23,0.78)';
    ctx.fillRect(renderX, rulerY, renderW, rulerHeight);
    const gridMarks = createCenteredStageGridMarks(totalStageW, gridScale);
    ctx.strokeStyle = '#e2e8f0';
    ctx.fillStyle = '#f8fafc';
    ctx.lineWidth = Math.max(1, scale);
    ctx.font = `${Math.max(7, Math.round(8 * scale))}px monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    gridMarks.forEach((mark) => {
      const x = mapStageXRatio(mark.positionRatio);
      ctx.beginPath();
      ctx.moveTo(x, rulerY);
      ctx.lineTo(x, rulerY + 7 * scale);
      ctx.stroke();
      if (shouldShowStageGridLabels(gridScale)) {
        ctx.fillText(formatStageGridLabel(mark.offsetMeters), x, rulerY + 8 * scale);
      }
    });
    ctx.fillStyle = '#ffffff';
    ctx.font = `${Math.max(7, Math.round(8 * scale))}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText('舞台前沿', Math.floor(renderX + renderW / 2), isRehearsalView ? rulerY + rulerHeight - 2 * scale : renderY + renderH - 2 * scale);
  };

  const handleExportVideo2D = async () => {
    if (inPointMs == null || outPointMs == null || outPointMs <= inPointMs) {
      if (inPointMs == null && outPointMs == null) {
        setProjectMessages(['请先设置导出范围：依次将播放头移到开始和结束位置，并在导出设置中把入点、出点设为“当前”。']);
      } else if (inPointMs == null) {
        setProjectMessages(['还没有设置入点。请将播放头移到导出开始位置，并在导出设置中把入点设为“当前”。']);
      } else if (outPointMs == null) {
        setProjectMessages(['还没有设置出点。请将播放头移到导出结束位置，并在导出设置中把出点设为“当前”。']);
      } else {
        setProjectMessages(['导出范围无效：出点必须晚于入点。']);
      }
      return;
    }
    const width = exportResolution === '4k' ? 3840 : exportResolution === '2k' ? 2560 : exportResolution === '720p' ? 1280 : 1920;
    const height = exportResolution === '4k' ? 2160 : exportResolution === '2k' ? 1440 : exportResolution === '720p' ? 720 : 1080;
    const fps = 30;
    const totalMs = outPointMs - inPointMs;
    const totalFrames = Math.ceil(totalMs / 1000 * fps);
    const stepMs = 1000 / fps;
    const reportExportProgress = createThrottledProgressReporter(setExportProgress);
    const downloadBaseName = `CosStage-export-${export2DView}-${Math.round(inPointMs)}-${Math.round(outPointMs)}`;
    const isDesktopElectron = Boolean(window.electronAPI?.isElectron);
    const hasWebCodecs = typeof VideoEncoder !== 'undefined';
    const videoBitrate = exportResolution === '4k' ? 20_000_000 : exportResolution === '2k' ? 10_000_000 : exportResolution === '720p' ? 2_500_000 : 5_000_000;
    const videoEncoderConfig = hasWebCodecs
      ? await getSupportedVideoEncoderConfig(width, height, fps, videoBitrate)
      : null;
    const canFastExport = videoEncoderConfig != null && (!mobile || !audioBuffer || typeof AudioEncoder !== 'undefined');
    const realtimeFormat = getMediaRecorderExportFormat();
    const initialExtension = canFastExport ? 'mp4' : realtimeFormat.extension;
    const showSaveFilePicker = mobile ? undefined : (window as any).showSaveFilePicker as
      | ((options?: any) => Promise<any>)
      | undefined;
    let mp4Writable: any = null;
    let realtimeWritable: any = null;
    let desktopExport: DesktopBinaryExportStream | null = null;
    if (!isDesktopElectron && showSaveFilePicker) {
      try {
        const handle = await showSaveFilePicker({
          suggestedName: `${downloadBaseName}.${initialExtension}`,
          types: [{
            description: canFastExport ? 'MP4 video' : realtimeFormat.description,
            accept: canFastExport
              ? { 'video/mp4': ['.mp4'] }
              : { [realtimeFormat.mimeType.split(';')[0]]: [`.${realtimeFormat.extension}`] },
          }],
        });
        if (canFastExport) {
          mp4Writable = await handle.createWritable();
        } else {
          realtimeWritable = await handle.createWritable();
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        console.warn('Streaming file picker unavailable, falling back to in-memory download:', err);
      }
    }
    if (isDesktopElectron) {
      desktopExport = await createDesktopBinaryExportStream(
        `${downloadBaseName}.${initialExtension}`,
        initialExtension,
      );
      if (!desktopExport) return;
    }

    setIsExporting(true);
    setExportProgress(0.02);

    // Desktop 2D export intentionally ignores prop textures / LED media to keep the path stable.
    const ledRenderer = isDesktopElectron ? null : await create2DExportLedRenderer();
    let stageBackgroundImage: HTMLImageElement | null = null;
    try {
      stageBackgroundImage = await create2DExportStageBackground();
    } catch (error) {
      console.warn('2D 导出舞台底图加载失败，将继续导出基础舞台：', error);
    }
    const modelFloorplanImages = await create2DExportModelFloorplans();

    // Shared canvas for rendering (reused across both paths to avoid holding all frames in memory)
    const tmpCanvas = document.createElement('canvas');
    tmpCanvas.width = width;
    tmpCanvas.height = height;

    const waitForEncoderQueueBelow = async (encoder: VideoEncoder | AudioEncoder, maxQueueSize: number) => {
      while (encoder.encodeQueueSize > maxQueueSize) {
        await new Promise<void>(resolve => {
          let settled = false;
          const cleanup = () => {
            if (settled) return;
            settled = true;
            encoder.removeEventListener('dequeue', onDequeue);
            clearTimeout(timeoutId);
            resolve();
          };
          const onDequeue = () => cleanup();
          const timeoutId = window.setTimeout(cleanup, 50);
          encoder.addEventListener('dequeue', onDequeue, { once: true });
        });
      }
    };

    const createFrameFromCanvas = async (timestamp: number, duration: number) => {
      try {
        return new VideoFrame(tmpCanvas, { timestamp, duration });
      } catch {
        const bitmap = await createImageBitmap(tmpCanvas);
        try {
          return new VideoFrame(bitmap, { timestamp, duration });
        } finally {
          bitmap.close();
        }
      }
    };

    if (canFastExport) {
      // --- WebCodecs + mp4-muxer (fast, offline) ---
      let videoEncoder: VideoEncoder | null = null;
      try {
        const { Muxer, ArrayBufferTarget, FileSystemWritableFileStreamTarget, StreamTarget } = await import('mp4-muxer');

        const hasAudio = audioBuffer != null && typeof AudioEncoder !== 'undefined';
        const sampleRate = audioBuffer?.sampleRate ?? 44100;
        const numChannels = audioBuffer?.numberOfChannels ?? 1;
        const activeDesktopExport = desktopExport;
        const desktopTarget = activeDesktopExport
          ? new StreamTarget({
              onData: (data, position) => activeDesktopExport.enqueue(data, position),
              chunked: true,
              chunkSize: 16 * 1024 * 1024,
            })
          : null;
        const arrayBufferTarget = !mp4Writable && !desktopTarget ? new ArrayBufferTarget() : null;
        const target = mp4Writable
          ? new FileSystemWritableFileStreamTarget(mp4Writable, { chunkSize: 16 * 1024 * 1024 })
          : desktopTarget ?? arrayBufferTarget;
        if (!target) throw new Error('MP4 export target was not initialized.');
        const muxer = new Muxer({
          target,
          video: { codec: 'avc', width, height },
          audio: hasAudio ? {
            codec: 'aac',
            numberOfChannels: numChannels,
            sampleRate,
          } : undefined,
          fastStart: false,
          firstTimestampBehavior: 'offset',
        });

        // --- Step 1: Render + Encode video (one frame at a time, no batch pre-render) ---
        let videoEncoderError: DOMException | null = null;
        videoEncoder = new VideoEncoder({
          output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
          error: (error) => {
            videoEncoderError = error;
            console.error('VideoEncoder error:', error);
          },
        });
        videoEncoder.configure(videoEncoderConfig);

        const ensureVideoEncoderOpen = () => {
          if (videoEncoderError) throw videoEncoderError;
          if (videoEncoder?.state === 'closed') {
            throw new Error('Video encoder closed unexpectedly.');
          }
        };

        for (let i = 0; i <= totalFrames; i++) {
          ensureVideoEncoderOpen();
          const t = inPointMs + i * stepMs;
          await renderFrameToCanvas(tmpCanvas, Math.min(t, outPointMs), {
            includeLabels: exportIncludeLabels,
            includeGrid: exportIncludeGrid,
            stageBackgroundImage,
            modelFloorplanImages,
            ledRenderer,
            view: export2DView,
          });
          const frame = await createFrameFromCanvas((i * 1_000_000) / fps, 1_000_000 / fps);
          try {
            ensureVideoEncoderOpen();
            videoEncoder.encode(frame, { keyFrame: i % (fps * 2) === 0 });
          } finally {
            frame.close();
          }
          await waitForEncoderQueueBelow(videoEncoder, 8);
          ensureVideoEncoderOpen();
          reportExportProgress((i / (totalFrames + 1)) * 0.7);
          if (i % 30 === 0) {
            await activeDesktopExport?.flush();
            await new Promise(r => setTimeout(r, 0));
          }
        }

        await withTimeout(videoEncoder.flush(), 15000, '2D 视频编码');
        videoEncoder.close();

        // --- Step 2: Encode audio (after video is fully flushed) ---
        if (hasAudio) {
          const audioEncoder = new AudioEncoder({
            output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
            error: (e) => console.error('AudioEncoder error:', e),
          });
          audioEncoder.configure({
            codec: 'mp4a.40.2',
            numberOfChannels: numChannels,
            sampleRate,
            bitrate: 128_000,
          });

          const audioInSamples = Math.floor(inPointMs / 1000 * sampleRate);
          const audioOutSamples = Math.floor(outPointMs / 1000 * sampleRate);
          const aacFrameSize = 1024;
          const totalAudioChunks = Math.ceil((audioOutSamples - audioInSamples) / aacFrameSize);

          const channelData: Float32Array[] = [];
          for (let ch = 0; ch < numChannels; ch++) {
            channelData.push(audioBuffer!.getChannelData(ch));
          }

          for (let base = 0; base < totalAudioChunks; base++) {
            const sampleStart = audioInSamples + base * aacFrameSize;
            if (sampleStart >= audioOutSamples) break;

            const data = new Float32Array(numChannels * aacFrameSize);
            for (let ch = 0; ch < numChannels; ch++) {
              const src = channelData[ch];
              const off = ch * aacFrameSize;
              for (let s = 0; s < aacFrameSize; s++) {
                data[off + s] = (sampleStart + s < src.length) ? src[sampleStart + s] : 0;
              }
            }

            const audioData = new AudioData({
              format: 'f32-planar',
              sampleRate,
              numberOfFrames: aacFrameSize,
              numberOfChannels: numChannels,
              timestamp: (base * aacFrameSize * 1_000_000) / sampleRate,
              data,
            });
            audioEncoder.encode(audioData);
            audioData.close();
            await waitForEncoderQueueBelow(audioEncoder, 32);

            if (base % 100 === 0) {
              reportExportProgress(0.85 + (base / totalAudioChunks) * 0.1);
              await new Promise(r => setTimeout(r, 0));
            }
          }

          setExportProgress(0.95);
          await withTimeout(audioEncoder.flush(), 15000, '2D 音频编码');
          audioEncoder.close();
        }

        muxer.finalize();
        if (mp4Writable) {
          await mp4Writable.close();
        } else if (activeDesktopExport) {
          await activeDesktopExport.close();
          desktopExport = null;
        } else if (arrayBufferTarget) {
          const bytes = new Uint8Array(arrayBufferTarget.buffer);
          downloadBlob(new Blob([bytes], { type: 'video/mp4' }), `${downloadBaseName}.mp4`);
        } else {
          throw new Error('MP4 export target was not initialized.');
        }

        setIsExporting(false);
        setExportProgress(1);
        ledRenderer?.dispose();
        return;
      } catch (err) {
        if (videoEncoder?.state !== 'closed') {
          try { videoEncoder?.close(); } catch { }
        }
        if (mp4Writable) {
          try { await mp4Writable.abort?.(); } catch { }
          mp4Writable = null;
        }
        if (desktopExport) {
          try { await desktopExport.abort(); } catch { }
          desktopExport = null;
        }
        console.error('WebCodecs export failed, falling back to MediaRecorder:', err);
        setProjectMessages([`高速导出失败，正在尝试实时录制：${err instanceof Error ? err.message : String(err)}`]);
      }
    }

    // --- Fallback: MediaRecorder (real-time playback, render on-the-fly) ---
    if (canFastExport) {
      if (!isDesktopElectron && showSaveFilePicker && !realtimeWritable) {
        try {
          const handle = await showSaveFilePicker({
            suggestedName: `${downloadBaseName}.${realtimeFormat.extension}`,
            types: [{
              description: realtimeFormat.description,
              accept: { [realtimeFormat.mimeType.split(';')[0]]: [`.${realtimeFormat.extension}`] },
            }],
          });
          realtimeWritable = await handle.createWritable();
        } catch (err) {
          setIsExporting(false);
          if (err instanceof DOMException && err.name === 'AbortError') return;
          console.warn('WebM file picker unavailable, falling back to in-memory download:', err);
        }
      }
    }
    if (isDesktopElectron && !desktopExport) {
      desktopExport = await createDesktopBinaryExportStream(
        `${downloadBaseName}.${realtimeFormat.extension}`,
        realtimeFormat.extension,
      );
      if (!desktopExport) {
        ledRenderer?.dispose();
        setIsExporting(false);
        return;
      }
    }

    const streamV = (tmpCanvas as any).captureStream ? (tmpCanvas as any).captureStream(fps) : null;
    if (!streamV) {
      if (realtimeWritable) {
        try { await realtimeWritable.abort?.(); } catch { }
      }
      if (desktopExport) {
        try { await desktopExport.abort(); } catch { }
        desktopExport = null;
      }
      setIsExporting(false);
      return;
    }

    const audioCtx = audioContextRef.current;
    let stream: MediaStream = streamV;
    let source: AudioBufferSourceNode | null = null;
    if (audioCtx && audioBuffer) {
      if (audioCtx.state === 'suspended') {
        try { await audioCtx.resume(); } catch { }
      }
      const dest = audioCtx.createMediaStreamDestination();
      source = audioCtx.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(dest);
      if (!mobile) source.connect(audioCtx.destination);
      stream = new MediaStream([...streamV.getVideoTracks(), ...dest.stream.getAudioTracks()]);
    }

    let activeRealtimeFormat = realtimeFormat;
    let recorder: MediaRecorder;
    try {
      const recorderFormats = realtimeWritable || desktopExport
        ? getMediaRecorderExportFormats().filter((format) => format.extension === realtimeFormat.extension)
        : getMediaRecorderExportFormats();
      const startedRecorder = startMediaRecorderWithFallback(stream, recorderFormats, 100);
      recorder = startedRecorder.recorder;
      activeRealtimeFormat = startedRecorder.format;
    } catch (err) {
      stream.getTracks().forEach((track) => track.stop());
      if (realtimeWritable) {
        try { await realtimeWritable.abort?.(); } catch { }
      }
      if (desktopExport) {
        try { await desktopExport.abort(); } catch { }
        desktopExport = null;
      }
      ledRenderer?.dispose();
      setIsExporting(false);
      setProjectMessages([`实时录制导出失败：${err instanceof Error ? err.message : String(err)}`]);
      return;
    }

    const mime = activeRealtimeFormat.mimeType;
    const chunks: Blob[] = [];
    let realtimeWriteChain = Promise.resolve();
    let realtimeWritePosition = 0;
    const realtimeDesktopExport = desktopExport;
    recorder.ondataavailable = (e: any) => {
      if (!e.data || e.data.size <= 0) return;
      if (realtimeWritable) {
        realtimeWriteChain = realtimeWriteChain.then(() => realtimeWritable.write(e.data));
      } else if (realtimeDesktopExport) {
        const dataBlob = e.data as Blob;
        realtimeWriteChain = realtimeWriteChain.then(async () => {
          const data = new Uint8Array(await dataBlob.arrayBuffer());
          realtimeDesktopExport.enqueue(data, realtimeWritePosition);
          realtimeWritePosition += data.byteLength;
          await realtimeDesktopExport.flush();
        });
      } else {
        chunks.push(e.data);
      }
    };

    if (source) source.start(0, inPointMs / 1000);

    const recordStart = performance.now();
    const drawFrame = async () => {
      const elapsed = performance.now() - recordStart;
      const currentFrameIdx = Math.min(Math.floor(elapsed / stepMs), totalFrames);
      const t = Math.min(inPointMs + currentFrameIdx * stepMs, outPointMs);
      await renderFrameToCanvas(tmpCanvas, t, {
        includeLabels: exportIncludeLabels,
        includeGrid: exportIncludeGrid,
        stageBackgroundImage,
        modelFloorplanImages,
        ledRenderer,
        view: export2DView,
      });
      reportExportProgress(0.7 + Math.min(0.3, (currentFrameIdx / totalFrames) * 0.3));

      if (elapsed < totalMs + stepMs) {
        requestAnimationFrame(() => { void drawFrame(); });
      } else {
        recorder.stop();
        if (source) { try { source.stop(); } catch { } }
      }
    };
    requestAnimationFrame(() => { void drawFrame(); });

    let blob: Blob;
    try {
      blob = await withTimeout(new Promise<Blob>((resolve, reject) => {
        recorder.onerror = (event) => reject((event as any).error || new Error('MediaRecorder 导出失败'));
        recorder.onstop = () => {
          realtimeWriteChain
            .then(async () => {
              if (realtimeWritable) {
                await realtimeWritable.close();
                resolve(new Blob([], { type: mime }));
              } else if (realtimeDesktopExport) {
                await realtimeDesktopExport.close();
                desktopExport = null;
                resolve(new Blob([], { type: mime }));
              } else {
                resolve(new Blob(chunks, { type: mime }));
              }
            })
            .catch(async err => {
              if (realtimeWritable) {
                try { await realtimeWritable.abort?.(); } catch { }
              }
              if (desktopExport) {
                try { await desktopExport.abort(); } catch { }
                desktopExport = null;
              }
              reject(err);
            });
        };
      }), Math.max(totalMs + 15000, 30000), '2D 实时录制');
    } catch (err) {
      stream.getTracks().forEach((track) => track.stop());
      if (desktopExport) {
        try { await desktopExport.abort(); } catch { }
        desktopExport = null;
      }
      ledRenderer?.dispose();
      setIsExporting(false);
      setProjectMessages([`实时录制导出失败：${err instanceof Error ? err.message : String(err)}`]);
      return;
    }

    stream.getTracks().forEach((track) => track.stop());
    setIsExporting(false);
    setExportProgress(1);
    ledRenderer?.dispose();

    if (!realtimeWritable && !realtimeDesktopExport) {
      downloadBlob(blob, `${downloadBaseName}.${activeRealtimeFormat.extension}`);
    }
  };

  const handleExportVideo3D = async () => {
    if (inPointMs == null || outPointMs == null || outPointMs <= inPointMs) return;

    const width = exportResolution === '4k' ? 3840 : exportResolution === '2k' ? 2560 : exportResolution === '720p' ? 1280 : 1920;
    const height = exportResolution === '4k' ? 2160 : exportResolution === '2k' ? 1440 : exportResolution === '720p' ? 720 : 1080;
    const fps = 30;
    const totalMs = outPointMs - inPointMs;
    const totalFrames = Math.ceil(totalMs / 1000 * fps);
    const stepMs = 1000 / fps;
    const reportExportProgress = createThrottledProgressReporter(setExportProgress);
    const downloadBaseName = `CosStage-3d-${exportCameraAngle}-${Math.round(inPointMs)}-${Math.round(outPointMs)}`;
    const hasWebCodecs = typeof VideoEncoder !== 'undefined';
    const videoBitrate = exportResolution === '4k' ? 20_000_000 : exportResolution === '2k' ? 10_000_000 : exportResolution === '720p' ? 2_500_000 : 5_000_000;
    const videoEncoderConfig = hasWebCodecs
      ? await getSupportedVideoEncoderConfig(width, height, fps, videoBitrate)
      : null;
    const canFastExport = videoEncoderConfig != null && (!mobile || !audioBuffer || typeof AudioEncoder !== 'undefined');
    const realtimeFormat = getMediaRecorderExportFormat();
    const isDesktopElectron = Boolean(window.electronAPI?.isElectron);
    const initialExtension = canFastExport ? 'mp4' : realtimeFormat.extension;
    const showSaveFilePicker = mobile ? undefined : (window as any).showSaveFilePicker as
      | ((options?: any) => Promise<any>)
      | undefined;
    let mp4Writable: any = null;
    let realtimeWritable: any = null;
    let desktopExport: DesktopBinaryExportStream | null = null;
    if (!isDesktopElectron && showSaveFilePicker) {
      try {
        const handle = await showSaveFilePicker({
          suggestedName: `${downloadBaseName}.${initialExtension}`,
          types: [{
            description: canFastExport ? 'MP4 video' : realtimeFormat.description,
            accept: canFastExport
              ? { 'video/mp4': ['.mp4'] }
              : { [realtimeFormat.mimeType.split(';')[0]]: [`.${realtimeFormat.extension}`] },
          }],
        });
        if (canFastExport) {
          mp4Writable = await handle.createWritable();
        } else {
          realtimeWritable = await handle.createWritable();
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        console.warn('Streaming file picker unavailable, falling back to in-memory download:', err);
      }
    }
    if (isDesktopElectron) {
      desktopExport = await createDesktopBinaryExportStream(
        `${downloadBaseName}.${initialExtension}`,
        initialExtension,
      );
      if (!desktopExport) return;
    }

    setIsExporting(true);
    setExportProgress(0);

    // Pre-load resources
    setExportProgress(0.03);
    await Promise.all([
      preloadLEDVideo(stageConfig, mediaCache),
      preloadStageBackground(stageConfig, mediaCache).catch((error) => {
        console.warn('3D 导出舞台底图预加载失败，将继续导出基础舞台：', error);
      }),
    ]);
    setExportProgress(0.08);

    // Create offline 3D scene
    const offline = await createOfflineScene(
      width, height, stageConfig, performers, exportCameraAngle, gridScale, mediaCache, exportIncludeGrid, exportIncludeLabels, showDirectionArrows, modelAssets,
    );

    // Pre-capture LED video frames for fast export (seeks once, then uses cache)
    try {
      await withTimeout(offline.prerenderLEDVideo(inPointMs, outPointMs, fps), 10000, '3D LED 预处理');
    } catch (err) {
      console.warn('3D LED pre-render timed out, continuing without cache:', err);
    }
    setExportProgress(0.12);

    // Canvas for capturing WebGL output
    const tmpCanvas = document.createElement('canvas');
    tmpCanvas.width = width;
    tmpCanvas.height = height;

    const waitForEncoderQueueBelow = async (encoder: VideoEncoder | AudioEncoder, maxQueueSize: number) => {
      while (encoder.encodeQueueSize > maxQueueSize) {
        await new Promise<void>(resolve => {
          let settled = false;
          const cleanup = () => {
            if (settled) return;
            settled = true;
            encoder.removeEventListener('dequeue', onDequeue);
            clearTimeout(timeoutId);
            resolve();
          };
          const onDequeue = () => cleanup();
          const timeoutId = window.setTimeout(cleanup, 50);
          encoder.addEventListener('dequeue', onDequeue, { once: true });
        });
      }
    };

    const createFrameFromCanvas = async (timestamp: number, duration: number) => {
      try {
        return new VideoFrame(tmpCanvas, { timestamp, duration });
      } catch {
        const bitmap = await createImageBitmap(tmpCanvas);
        try {
          return new VideoFrame(bitmap, { timestamp, duration });
        } finally {
          bitmap.close();
        }
      }
    };

    if (canFastExport) {
      // --- WebCodecs + mp4-muxer (fast, offline) ---
      let videoEncoder: VideoEncoder | null = null;
      try {
        const { Muxer, ArrayBufferTarget, FileSystemWritableFileStreamTarget, StreamTarget } = await import('mp4-muxer');

        const hasAudio = audioBuffer != null && typeof AudioEncoder !== 'undefined';
        const sampleRate = audioBuffer?.sampleRate ?? 44100;
        const numChannels = audioBuffer?.numberOfChannels ?? 1;
        const activeDesktopExport = desktopExport;
        const desktopTarget = activeDesktopExport
          ? new StreamTarget({
              onData: (data, position) => activeDesktopExport.enqueue(data, position),
              chunked: true,
              chunkSize: 16 * 1024 * 1024,
            })
          : null;
        const arrayBufferTarget = !mp4Writable && !desktopTarget ? new ArrayBufferTarget() : null;
        const target = mp4Writable
          ? new FileSystemWritableFileStreamTarget(mp4Writable, { chunkSize: 16 * 1024 * 1024 })
          : desktopTarget ?? arrayBufferTarget;
        if (!target) throw new Error('MP4 export target was not initialized.');
        const muxer = new Muxer({
          target,
          video: { codec: 'avc', width, height },
          audio: hasAudio ? {
            codec: 'aac',
            numberOfChannels: numChannels,
            sampleRate,
          } : undefined,
          fastStart: false,
          firstTimestampBehavior: 'offset',
        });

        // --- Step 1: Render + Encode video ---
        let videoEncoderError: DOMException | null = null;
        videoEncoder = new VideoEncoder({
          output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
          error: (error) => {
            videoEncoderError = error;
            console.error('VideoEncoder error:', error);
          },
        });
        videoEncoder.configure(videoEncoderConfig);

        const ensureVideoEncoderOpen = () => {
          if (videoEncoderError) throw videoEncoderError;
          if (videoEncoder?.state === 'closed') {
            throw new Error('Video encoder closed unexpectedly.');
          }
        };

        for (let i = 0; i <= totalFrames; i++) {
          ensureVideoEncoderOpen();
          const t = inPointMs + i * stepMs;
          const clampedT = Math.min(t, outPointMs);
          const sceneState = computeSceneStateAtTime(clampedT);

          // Update scene and render (await LED video seek if present)
          offline.updateAtTime(clampedT, sceneState.positions, sceneState.rotations, sceneState.hiddenGroupIds);
          offline.renderer.render(offline.scene, offline.camera);

          // Copy WebGL canvas to tmpCanvas for VideoFrame
          const ctx = tmpCanvas.getContext('2d')!;
          ctx.clearRect(0, 0, width, height);
          ctx.drawImage(offline.renderer.domElement, 0, 0);

          const frame = await createFrameFromCanvas((i * 1_000_000) / fps, 1_000_000 / fps);
          try {
            ensureVideoEncoderOpen();
            videoEncoder.encode(frame, { keyFrame: i % (fps * 2) === 0 });
          } finally {
            frame.close();
          }
          await waitForEncoderQueueBelow(videoEncoder, 8);
          ensureVideoEncoderOpen();
          reportExportProgress((i / (totalFrames + 1)) * 0.7);
          if (i % 30 === 0) {
            await activeDesktopExport?.flush();
            await new Promise(r => setTimeout(r, 0));
          }
        }

        await withTimeout(videoEncoder.flush(), 15000, '3D 视频编码');
        videoEncoder.close();

        // --- Step 2: Encode audio (after video is fully flushed) ---
        if (hasAudio) {
          const audioEncoder = new AudioEncoder({
            output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
            error: (e) => console.error('AudioEncoder error:', e),
          });
          audioEncoder.configure({
            codec: 'mp4a.40.2',
            numberOfChannels: numChannels,
            sampleRate,
            bitrate: 128_000,
          });

          const audioInSamples = Math.floor(inPointMs / 1000 * sampleRate);
          const audioOutSamples = Math.floor(outPointMs / 1000 * sampleRate);
          const aacFrameSize = 1024;
          const totalAudioChunks = Math.ceil((audioOutSamples - audioInSamples) / aacFrameSize);

          const channelData: Float32Array[] = [];
          for (let ch = 0; ch < numChannels; ch++) {
            channelData.push(audioBuffer!.getChannelData(ch));
          }

          for (let base = 0; base < totalAudioChunks; base++) {
            const sampleStart = audioInSamples + base * aacFrameSize;
            if (sampleStart >= audioOutSamples) break;

            const data = new Float32Array(numChannels * aacFrameSize);
            for (let ch = 0; ch < numChannels; ch++) {
              const src = channelData[ch];
              const off = ch * aacFrameSize;
              for (let s = 0; s < aacFrameSize; s++) {
                data[off + s] = (sampleStart + s < src.length) ? src[sampleStart + s] : 0;
              }
            }

            const audioData = new AudioData({
              format: 'f32-planar',
              sampleRate,
              numberOfFrames: aacFrameSize,
              numberOfChannels: numChannels,
              timestamp: (base * aacFrameSize * 1_000_000) / sampleRate,
              data,
            });
            audioEncoder.encode(audioData);
            audioData.close();
            await waitForEncoderQueueBelow(audioEncoder, 32);

            if (base % 100 === 0) {
              reportExportProgress(0.85 + (base / totalAudioChunks) * 0.1);
              await new Promise(r => setTimeout(r, 0));
            }
          }

          setExportProgress(0.95);
          await withTimeout(audioEncoder.flush(), 15000, '3D 音频编码');
          audioEncoder.close();
        }

        muxer.finalize();
        if (mp4Writable) {
          await mp4Writable.close();
        } else if (activeDesktopExport) {
          await activeDesktopExport.close();
          desktopExport = null;
        } else if (arrayBufferTarget) {
          const bytes = new Uint8Array(arrayBufferTarget.buffer);
          downloadBlob(new Blob([bytes], { type: 'video/mp4' }), `${downloadBaseName}.mp4`);
        } else {
          throw new Error('MP4 export target was not initialized.');
        }

        offline.dispose();
        setIsExporting(false);
        setExportProgress(1);
        return;
      } catch (err) {
        if (videoEncoder?.state !== 'closed') {
          try { videoEncoder?.close(); } catch { }
        }
        if (mp4Writable) {
          try { await mp4Writable.abort?.(); } catch { }
          mp4Writable = null;
        }
        if (desktopExport) {
          try { await desktopExport.abort(); } catch { }
          desktopExport = null;
        }
        console.error('WebCodecs 3D export failed, falling back to MediaRecorder:', err);
        setProjectMessages([`高速导出失败，正在尝试实时录制：${err instanceof Error ? err.message : String(err)}`]);
      }
    }

    // --- Fallback: MediaRecorder (real-time rendering) ---
    if (canFastExport) {
      if (!isDesktopElectron && showSaveFilePicker && !realtimeWritable) {
        try {
          const handle = await showSaveFilePicker({
            suggestedName: `${downloadBaseName}.${realtimeFormat.extension}`,
            types: [{
              description: realtimeFormat.description,
              accept: { [realtimeFormat.mimeType.split(';')[0]]: [`.${realtimeFormat.extension}`] },
            }],
          });
          realtimeWritable = await handle.createWritable();
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') {
            offline.dispose();
            setIsExporting(false);
            return;
          }
          console.warn('WebM file picker unavailable, falling back to in-memory download:', err);
        }
      }
    }
    if (isDesktopElectron && !desktopExport) {
      desktopExport = await createDesktopBinaryExportStream(
        `${downloadBaseName}.${realtimeFormat.extension}`,
        realtimeFormat.extension,
      );
      if (!desktopExport) {
        offline.dispose();
        setIsExporting(false);
        return;
      }
    }

    const streamV = (offline.renderer.domElement as any).captureStream
      ? (offline.renderer.domElement as any).captureStream(fps)
      : null;
    if (!streamV) {
      if (realtimeWritable) {
        try { await realtimeWritable.abort?.(); } catch { }
      }
      if (desktopExport) {
        try { await desktopExport.abort(); } catch { }
        desktopExport = null;
      }
      offline.dispose();
      setIsExporting(false);
      return;
    }

    const audioCtx = audioContextRef.current;
    let stream: MediaStream = streamV;
    let source: AudioBufferSourceNode | null = null;
    if (audioCtx && audioBuffer) {
      if (audioCtx.state === 'suspended') {
        try { await audioCtx.resume(); } catch { }
      }
      const dest = audioCtx.createMediaStreamDestination();
      source = audioCtx.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(dest);
      if (!mobile) source.connect(audioCtx.destination);
      stream = new MediaStream([...streamV.getVideoTracks(), ...dest.stream.getAudioTracks()]);
    }

    let activeRealtimeFormat = realtimeFormat;
    let recorder: MediaRecorder;
    try {
      const recorderFormats = realtimeWritable || desktopExport
        ? getMediaRecorderExportFormats().filter((format) => format.extension === realtimeFormat.extension)
        : getMediaRecorderExportFormats();
      const startedRecorder = startMediaRecorderWithFallback(stream, recorderFormats, 100);
      recorder = startedRecorder.recorder;
      activeRealtimeFormat = startedRecorder.format;
    } catch (err) {
      stream.getTracks().forEach((track) => track.stop());
      if (realtimeWritable) {
        try { await realtimeWritable.abort?.(); } catch { }
      }
      if (desktopExport) {
        try { await desktopExport.abort(); } catch { }
        desktopExport = null;
      }
      offline.dispose();
      setIsExporting(false);
      setProjectMessages([`实时录制导出失败：${err instanceof Error ? err.message : String(err)}`]);
      return;
    }

    const mime = activeRealtimeFormat.mimeType;
    const chunks: Blob[] = [];
    let realtimeWriteChain = Promise.resolve();
    let realtimeWritePosition = 0;
    const realtimeDesktopExport = desktopExport;
    recorder.ondataavailable = (e: any) => {
      if (!e.data || e.data.size <= 0) return;
      if (realtimeWritable) {
        realtimeWriteChain = realtimeWriteChain.then(() => realtimeWritable.write(e.data));
      } else if (realtimeDesktopExport) {
        const dataBlob = e.data as Blob;
        realtimeWriteChain = realtimeWriteChain.then(async () => {
          const data = new Uint8Array(await dataBlob.arrayBuffer());
          realtimeDesktopExport.enqueue(data, realtimeWritePosition);
          realtimeWritePosition += data.byteLength;
          await realtimeDesktopExport.flush();
        });
      } else {
        chunks.push(e.data);
      }
    };

    if (source) source.start(0, inPointMs / 1000);

    const recordStart = performance.now();
    const drawFrame = async () => {
      const elapsed = performance.now() - recordStart;
      const currentFrameIdx = Math.min(Math.floor(elapsed / stepMs), totalFrames);
      const t = Math.min(inPointMs + currentFrameIdx * stepMs, outPointMs);
      const sceneState = computeSceneStateAtTime(t);

      offline.updateAtTime(t, sceneState.positions, sceneState.rotations, sceneState.hiddenGroupIds);
      offline.renderer.render(offline.scene, offline.camera);

      reportExportProgress(0.7 + Math.min(0.3, (currentFrameIdx / totalFrames) * 0.3));

      if (elapsed < totalMs + stepMs) {
        requestAnimationFrame(drawFrame);
      } else {
        recorder.stop();
        if (source) { try { source.stop(); } catch { } }
        offline.dispose();
      }
    };
    requestAnimationFrame(drawFrame);

    let blob: Blob;
    try {
      blob = await withTimeout(new Promise<Blob>((resolve, reject) => {
        recorder.onerror = (event) => reject((event as any).error || new Error('MediaRecorder 导出失败'));
        recorder.onstop = () => {
          realtimeWriteChain
            .then(async () => {
              if (realtimeWritable) {
                await realtimeWritable.close();
                resolve(new Blob([], { type: mime }));
              } else if (realtimeDesktopExport) {
                await realtimeDesktopExport.close();
                desktopExport = null;
                resolve(new Blob([], { type: mime }));
              } else {
                resolve(new Blob(chunks, { type: mime }));
              }
            })
            .catch(async err => {
              if (realtimeWritable) {
                try { await realtimeWritable.abort?.(); } catch { }
              }
              if (desktopExport) {
                try { await desktopExport.abort(); } catch { }
                desktopExport = null;
              }
              reject(err);
            });
        };
      }), Math.max(totalMs + 15000, 30000), '3D 实时录制');
    } catch (err) {
      stream.getTracks().forEach((track) => track.stop());
      if (desktopExport) {
        try { await desktopExport.abort(); } catch { }
        desktopExport = null;
      }
      offline.dispose();
      setIsExporting(false);
      setProjectMessages([`实时录制导出失败：${err instanceof Error ? err.message : String(err)}`]);
      return;
    }

    stream.getTracks().forEach((track) => track.stop());
    setIsExporting(false);
    setExportProgress(1);

    if (!realtimeWritable && !realtimeDesktopExport) {
      downloadBlob(blob, `${downloadBaseName}.${activeRealtimeFormat.extension}`);
    }
  };

  return { handleExportVideo2D, handleExportVideo3D };
}
