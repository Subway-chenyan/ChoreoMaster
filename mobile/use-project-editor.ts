import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { editHistory } from './editor-model';
import { saveMobileProject } from './project-store';
import type { ProjectDocument } from '../types';
import { referencedAssets, type PortableProject } from './project-package';

// 每次已提交编辑立即排队持久化；拖动的临时预览留在界面组件中。
export function useProjectEditor(id: string, initial: PortableProject) {
  const [history, dispatch] = useReducer(editHistory, { past: [], present: initial.document, future: [] });
  const [assets, setAssets] = useState(initial.assets);
  const [recovery, setRecovery] = useState(initial.recovery);
  // 无法识别用途的原有附件始终保留，替换过的文件留在内存供撤销使用。
  const [extras] = useState(() => {
    const known = new Set([
      ...referencedAssets(initial.document),
      ...(initial.recovery ? referencedAssets(initial.recovery.document) : []),
    ]);
    return Object.keys(initial.assets).filter((path) => !known.has(path));
  });
  const exportAssets = useMemo(() => {
    const keep = new Set([...extras, ...referencedAssets(history.present)]);
    return Object.fromEntries(Object.entries(assets).filter(([path]) => keep.has(path)));
  }, [extras, assets, history.present]);
  const savedAssets = useMemo(() => {
    if (!recovery) return exportAssets;
    const retained = referencedAssets(recovery.document).filter((path) => assets[path]);
    return { ...exportAssets, ...Object.fromEntries(retained.map((path) => [path, assets[path]])) };
  }, [exportAssets, assets, recovery]);
  const persistedAssets = useRef(initial.assets);
  const [saveStatus, setSaveStatus] = useState<'saving' | 'saved' | 'error'>('saved');
  const [saveError, setSaveError] = useState('');
  const chain = useRef<Promise<void>>(Promise.resolve());
  const latest = useRef({ document: initial.document, assets: initial.assets });
  const revision = useRef(0);
  latest.current = { document: history.present, assets: savedAssets };
  const persist = useCallback(
    (document: ProjectDocument, files: Record<string, Blob>) => {
      const request = ++revision.current;
      setSaveStatus('saving');
      const next = chain.current
        .catch(() => undefined)
        .then(async () => {
          // 在队列内比较已落盘的版本，快速替换和撤销时也不会漏写文件。
          const changed =
            Object.keys(files).length !== Object.keys(persistedAssets.current).length ||
            Object.entries(files).some(([key, value]) => persistedAssets.current[key] !== value);
          await saveMobileProject(id, document, changed ? files : undefined, undefined, recovery);
          persistedAssets.current = files;
        });
      chain.current = next;
      void next.then(
        () => {
          if (revision.current === request) {
            setSaveStatus('saved');
            setSaveError('');
          }
        },
        (error: unknown) => {
          if (revision.current === request) {
            setSaveStatus('error');
            setSaveError(error instanceof Error ? error.message : '本机保存失败');
          }
        }
      );
      return next;
    },
    [id, recovery]
  );
  useEffect(() => {
    void persist(history.present, savedAssets).catch(() => undefined);
  }, [history.present, savedAssets, persist]);
  const flush = useCallback(() => persist(latest.current.document, latest.current.assets), [persist]);
  useEffect(() => {
    const leaving = () => {
      if (document.visibilityState === 'hidden') void flush().catch(() => undefined);
    };
    const preventLoss = (event: BeforeUnloadEvent) => {
      if (saveStatus !== 'saved') {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    document.addEventListener('visibilitychange', leaving);
    window.addEventListener('beforeunload', preventLoss);
    return () => {
      document.removeEventListener('visibilitychange', leaving);
      window.removeEventListener('beforeunload', preventLoss);
    };
  }, [flush, saveStatus]);
  return {
    history,
    exportAssets,
    recovery,
    setRecovery,
    document: history.present,
    dispatch,
    assets,
    setAssets,
    saveStatus,
    saveError,
    flush,
  };
}
