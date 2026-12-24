import React, { useEffect, useRef, useState } from 'react';
import { Box, Pencil, Trash2 } from 'lucide-react';
import type {
  Frame,
  GlbImportCommitInput,
  GlbImportSession,
  ParametricAssetSaveInput,
  Performer,
  ProjectDocument,
  ProjectModelAsset,
} from '../../types';
import { getBuiltinModelAssets } from '../../electron/builtin-model-assets';
import {
  deleteLocalModel,
  listLocalModels,
  loadLocalModelFiles,
  newId,
  saveLocalModel,
} from '../../mobile/project-store';
import { builtinModelSnapshot, inspectMobileGlb, mobileModel } from '../../mobile/models';
import { calculateModelStageFitScale, createForwardFrameUpdates } from '../../utils/model-placement';
import { getModelAssetDefaultColor } from '../../utils/model-runtime';
import { MobileSheet } from './MobileSheet';
import ModelerWorkspace from '../model-assets/ModelerWorkspace';
import GlbImportDialog from '../model-assets/GlbImportDialog';

const builtins = getBuiltinModelAssets();
type Props = {
  doc: ProjectDocument;
  frame?: Frame;
  assets: Record<string, Blob>;
  models: Record<string, ProjectModelAsset>;
  close: () => void;
  save: (doc: ProjectDocument, files?: Record<string, Blob>, actorId?: string) => void;
};
export default function MobileModels({ doc, frame, models, close, save, assets }: Props) {
  const [editing, setEditing] = useState<ProjectModelAsset | null>();
  const [session, setSession] = useState<{ info: GlbImportSession; file: File }>();
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [fit, setFit] = useState(true);
  const [local, setLocal] = useState<ProjectModelAsset[]>([]);
  const [removing, setRemoving] = useState<string>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    void listLocalModels().then(
      (items) => {
        if (active) setLocal(items);
      },
      () => {
        if (active) setError('无法打开本机模型库，仍可使用项目内模型');
      }
    );
    return () => {
      active = false;
    };
  }, []);
  const picker = useRef<HTMLInputElement>(null);
  useEffect(
    () => () => {
      if (session) URL.revokeObjectURL(session.info.modelUrl);
    },
    [session]
  );
  const store = async (input: ParametricAssetSaveInput | GlbImportCommitInput) => {
    const { model, files } = await mobileModel(input, session?.file, assets);
    await saveLocalModel(model, files);
    setLocal((items) => [model, ...items]);
    save({ ...doc, modelAssets: { ...doc.modelAssets, [model.id]: model } }, files);
    return model;
  };
  const place = async (source: ProjectModelAsset) => {
    if (!frame || busy) return;
    setBusy(true);
    setError('');
    try {
      const inProject = Boolean(doc.modelAssets[source.id]);
      const asset = !inProject && source.origin === 'builtin' ? await builtinModelSnapshot(source) : source;
      const files = !inProject && source.origin === 'user' ? await loadLocalModelFiles(asset.id) : undefined;
      const size = asset.intrinsicSize;
      const ratio = fit ? calculateModelStageFitScale(doc.stageConfig, size) : 1;
      const actor: Performer = {
        id: newId(),
        type: 'prop',
        name: asset.name,
        label: asset.name,
        shape: 'square',
        propCategory: asset.defaultUsage,
        modelAssetId: asset.id,
        modelAspectLocked: true,
        color: getModelAssetDefaultColor(asset) ?? '#ffffff',
        width: size.width * ratio,
        height: size.height * ratio,
        depth: size.depth * ratio,
      };
      const changes = createForwardFrameUpdates(doc.frames, frame.id, actor.id, { x: 50, y: 50 });
      save(
        {
          ...doc,
          modelAssets: { ...doc.modelAssets, [asset.id]: asset },
          performers: [...doc.performers, actor],
          frames: doc.frames.map((f) =>
            changes[f.id]
              ? {
                  ...f,
                  positions: { ...f.positions, ...changes[f.id].positions },
                  rotations: { ...f.rotations, ...changes[f.id].rotations },
                }
              : f
          ),
        },
        files,
        actor.id
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '无法加载模型');
    } finally {
      setBusy(false);
    }
  };
  if (editing !== undefined)
    return (
      <ModelerWorkspace
        asset={editing}
        onClose={() => setEditing(undefined)}
        saveLocal={store}
        onSaved={() => {
          setEditing(undefined);
          setQuery('');
        }}
      />
    );
  if (session)
    return (
      <GlbImportDialog
        session={session.info}
        onCancel={() => setSession(undefined)}
        saveLocal={store}
        onSaved={() => {
          setSession(undefined);
          setQuery('');
        }}
      />
    );
  return (
    <MobileSheet title="3D 模型库" onClose={close}>
      <div className="mobile-form">
        <div className="mobile-action-grid">
          <button onClick={() => setEditing(null)}>新建模型</button>
          <button onClick={() => picker.current?.click()}>导入 GLB</button>
        </div>
        <input
          type="file"
          ref={picker}
          hidden
          accept=".glb,model/gltf-binary"
          aria-label="选择 GLB 模型"
          onChange={async (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            e.target.value = '';
            setError('');
            try {
              setSession({ info: await inspectMobileGlb(file), file });
            } catch (cause) {
              setError(cause instanceof Error ? cause.message : '模型读取失败');
            }
          }}
        />
        {error && <p role="alert">{error}</p>}
        <input
          type="search"
          aria-label="搜索模型"
          placeholder="搜索模型名称或标签"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <label className="mobile-toggle">
          <input type="checkbox" checked={fit} onChange={(e) => setFit(e.target.checked)} />
          大模型自动适配舞台
        </label>
        <p className="mobile-muted">点模型放到当前及后续队形。新建、导入和编辑会另存到本机，可跨项目复用。</p>
        {[
          ...Object.values(doc.modelAssets),
          ...local.filter((a) => !doc.modelAssets[a.id]),
          ...builtins.filter((a) => !doc.modelAssets[a.id]),
        ]
          .filter((a) => [a.name, ...a.tags].join(' ').toLowerCase().includes(query.toLowerCase()))
          .map((asset) => (
            <div className="mobile-inline" key={asset.id}>
              <button className="mobile-row" disabled={!frame || busy} onClick={() => void place(asset)}>
                {models[asset.id]?.thumbnail?.runtimeUrl ? (
                  <img width={40} src={models[asset.id].thumbnail?.runtimeUrl} alt="" />
                ) : (
                  <Box size={20} />
                )}
                <span>
                  {asset.name}
                  <small>
                    {asset.origin === 'builtin' ? '内置' : doc.modelAssets[asset.id] ? '本项目' : '本机库'} ·{' '}
                    {asset.defaultUsage === 'platform' ? '平台' : '道具'}
                  </small>
                </span>
              </button>
              {asset.format === 'parametric' && (doc.modelAssets[asset.id] || asset.origin === 'builtin') && (
                <button
                  className="mobile-icon"
                  aria-label={'编辑模型 ' + asset.name}
                  onClick={() => setEditing(models[asset.id] ?? asset)}
                >
                  <Pencil size={16} />
                </button>
              )}
              {asset.origin === 'user' &&
                !doc.modelAssets[asset.id] &&
                (removing === asset.id ? (
                  <button
                    className="mobile-danger"
                    onClick={async () => {
                      try {
                        await deleteLocalModel(asset.id);
                        setLocal((items) => items.filter((item) => item.id !== asset.id));
                        setRemoving(undefined);
                      } catch {
                        setError('本机模型移除失败');
                      }
                    }}
                  >
                    确认从本机库移除
                  </button>
                ) : (
                  <button
                    className="mobile-icon"
                    aria-label={'从本机库移除 ' + asset.name}
                    onClick={() => setRemoving(asset.id)}
                  >
                    <Trash2 size={16} />
                  </button>
                ))}
              {asset.origin === 'user' && doc.modelAssets[asset.id] && (
                <button
                  className="mobile-icon"
                  aria-label={'移除模型 ' + asset.name}
                  disabled={doc.performers.some((p) => p.modelAssetId === asset.id)}
                  onClick={() => {
                    const next = { ...doc.modelAssets };
                    delete next[asset.id];
                    save({ ...doc, modelAssets: next });
                  }}
                >
                  <Trash2 size={16} />
                </button>
              )}
            </div>
          ))}
      </div>
    </MobileSheet>
  );
}
