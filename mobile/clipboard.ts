import type { Frame, ProjectDocument, ProjectModelAsset } from '../types';
import {
  pasteFormationPayload,
  pastePerformerPayload,
  pasteSameProjectFormationPayload,
  pasteSameProjectPerformerPayload,
  type FormationClipboardPayload,
  type PerformerClipboardPayload,
} from '../utils/cross-project-clipboard';
import { referencedAssets } from './project-package';
import { newId } from './project-store';
import { nudgeActors } from './editor-model';

type Clipboard = {
  source: string;
  payload: PerformerClipboardPayload | FormationClipboardPayload;
  assets: Record<string, Blob>;
};

// 仅在当前应用会话保留，跨项目复制时不把音乐、舞台图等无关素材带入目标。
let clipboard: Clipboard | undefined;
export const currentClipboard = () => clipboard;

export function copySelection(
  source: string,
  doc: ProjectDocument,
  assets: Record<string, Blob>,
  frame: Frame,
  ids?: string[]
) {
  const performers = doc.performers.filter((p) =>
    ids ? ids.includes(p.id) : Boolean(frame.positions[p.id])
  );
  const groups = doc.performerGroups.filter((g) => performers.some((p) => p.groupId === g.id));
  const modelAssets = Object.fromEntries(
    Object.entries(doc.modelAssets).filter(([key]) => performers.some((p) => p.modelAssetId === key))
  );
  const paths = referencedAssets({
    ...doc,
    musicAsset: null,
    modelAssets,
    stageConfig: { width: 1, depth: 1 },
  });
  const scene = Object.fromEntries(
    performers
      .filter((p) => frame.positions[p.id])
      .map((p) => [
        p.id,
        { position: frame.positions[p.id], rotation: frame.rotations?.[p.id] ?? p.rotation },
      ])
  );
  clipboard = {
    source,
    assets: Object.fromEntries(paths.filter((path) => assets[path]).map((path) => [path, assets[path]])),
    payload: ids
      ? { kind: 'performers', performers, groups, modelAssets, scene }
      : { kind: 'formation', performers, groups, modelAssets, frame },
  };
  return clipboard;
}

export function pasteSelection(
  target: string,
  doc: ProjectDocument,
  frame: Frame,
  assets: Record<string, Blob>,
  clip: Clipboard
) {
  const { payload } = clip;
  const same = clip.source === target;
  const groups = new Set(doc.performerGroups.map((g) => g.id));
  const performers = new Set(doc.performers.map((p) => p.id));
  const modelAssets = { ...doc.modelAssets };
  const nextAssets = { ...assets };
  const remap = new Map<string, string>();
  const paths = new Map<string, string>();
  if (!same || Object.keys(payload.modelAssets ?? {}).some((key) => !modelAssets[key])) {
    for (const [path, file] of Object.entries(clip.assets)) {
      const destination = 'assets/models/' + newId() + '/' + path.split('/').at(-1);
      paths.set(path, destination);
      nextAssets[destination] = file;
    }
    for (const [key, asset] of Object.entries(payload.modelAssets ?? {})) {
      const id = newId();
      remap.set(key, id);
      const model: ProjectModelAsset = JSON.parse(
        JSON.stringify(asset, (field, value) => (field === 'assetPath' ? paths.get(value) ?? value : value))
      );
      modelAssets[id] = { ...model, id };
    }
  }
  const end = Math.max(0, ...doc.frames.map((f) => f.startTime + f.duration)) + 2000;
  const result =
    payload.kind === 'formation'
      ? same
        ? pasteSameProjectFormationPayload(payload, end, newId, performers, groups)
        : pasteFormationPayload(payload, end, newId)
      : same
      ? pasteSameProjectPerformerPayload(payload, frame.id, newId, groups)
      : pastePerformerPayload(payload, frame.id, newId);
  const added = result.performers.map((p) =>
    p.modelAssetId && remap.has(p.modelAssetId) ? { ...p, modelAssetId: remap.get(p.modelAssetId) } : p
  );
  const frames =
    'frame' in result
      ? [...doc.frames, result.frame]
      : doc.frames.map((f) => {
          const patch = result.frameUpdates[f.id];
          if (!patch) return f;
          return {
            ...f,
            positions: { ...f.positions, ...patch.positions },
            rotations: { ...f.rotations, ...patch.rotations },
          };
        });
  const selected = added.map((p) => p.id);
  const updated = {
    ...doc,
    frames,
    performers: [...doc.performers, ...added],
    performerGroups: [...doc.performerGroups, ...result.groups],
    modelAssets,
  };
  // 在原队形内复制，略微错开新对象，便于手指单独选取。
  const overlap =
    same &&
    payload.kind === 'performers' &&
    Object.entries(payload.scene).some(
      ([id, entry]) =>
        frame.positions[id]?.x === entry.position.x && frame.positions[id]?.y === entry.position.y
    );
  return {
    document: overlap ? nudgeActors(updated, frame.id, selected, 0.6, 0.6) : updated,
    assets: paths.size ? nextAssets : assets,
    frame: 'frame' in result ? result.frame : frame,
    selected,
  };
}
