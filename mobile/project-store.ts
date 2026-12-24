import type { ProjectDocument, ProjectModelAsset } from '../types';
import { getMissingAssets, rehearsalWarnings, type PortableProject } from './project-package';

export interface MobileProjectMeta {
  mode?: 'rehearsal';
  id: string;
  name: string;
  updatedAt: number;
  actors: number;
  formations: number;
}
export type RecoveryPoint = { savedAt: number; document: ProjectDocument };
interface StoredProject extends MobileProjectMeta {
  recovery?: RecoveryPoint;
  document: ProjectDocument;
}
const DB_NAME = 'cosstage-mobile';
const connections = new Map<string, Promise<IDBDatabase>>();
const LIBRARY = 'cosstage-mobile-models';
function database(name = DB_NAME): Promise<IDBDatabase> {
  const existing = connections.get(name);
  if (existing) return existing;
  const connection = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(name === LIBRARY ? 'models' : 'projects', { keyPath: 'id' });
      request.result.createObjectStore('assets');
    };
    request.onerror = () => {
      connections.delete(name);
      reject(request.error);
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => {
        request.result.close();
        connections.delete(name);
      };
      resolve(request.result);
    };
  });
  connections.set(name, connection);
  return connection;
}
function completed(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error('本机存储写入失败'));
    transaction.onabort = () => reject(transaction.error ?? new Error('本机存储操作已取消'));
  });
}
function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
export function newId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}
export async function saveMobileProject(
  id: string,
  document: ProjectDocument,
  assets?: Record<string, Blob>,
  mode?: 'rehearsal',
  recovery?: RecoveryPoint
): Promise<void> {
  const db = await database();
  const transaction = db.transaction(assets ? ['projects', 'assets'] : ['projects'], 'readwrite');
  const done = completed(transaction);
  const value: StoredProject = {
    ...(mode ? { mode } : {}),
    ...(recovery ? { recovery } : {}),
    id,
    name: document.name,
    updatedAt: Date.now(),
    actors: document.performers.filter((p) => p.type !== 'prop').length,
    formations: document.frames.length,
    document,
  };
  try {
    transaction.objectStore('projects').put(value);
    if (assets) transaction.objectStore('assets').put(assets, id);
  } catch (error) {
    transaction.abort();
    await done.catch(() => undefined);
    throw error;
  }
  await done;
}
export async function listMobileProjects(): Promise<MobileProjectMeta[]> {
  const db = await database();
  const entries = await result<StoredProject[]>(db.transaction('projects').objectStore('projects').getAll());
  return entries
    .map(({ document: _, recovery: _recovery, ...meta }) => meta)
    .sort((a, b) => b.updatedAt - a.updatedAt);
}
export async function loadMobileProject(id: string): Promise<PortableProject> {
  const db = await database();
  const transaction = db.transaction(['projects', 'assets']);
  const [entry, assets] = await Promise.all([
    result<StoredProject | undefined>(transaction.objectStore('projects').get(id)),
    result<Record<string, Blob> | undefined>(transaction.objectStore('assets').get(id)),
  ]);
  if (!entry) throw new Error('找不到此项目');
  return {
    mode: entry.mode,
    recovery: entry.recovery,
    document: entry.document,
    assets: assets ?? {},
    warnings: (entry.mode === 'rehearsal' ? rehearsalWarnings : getMissingAssets)(
      entry.document,
      assets ?? {}
    ),
  };
}
export async function deleteMobileProject(id: string): Promise<void> {
  const db = await database();
  const transaction = db.transaction(['projects', 'assets'], 'readwrite');
  const done = completed(transaction);
  transaction.objectStore('projects').delete(id);
  transaction.objectStore('assets').delete(id);
  await done;
}

// 模型库独立于项目。浏览时只读清单，放置时才加载二进制文件。
export async function listLocalModels(): Promise<ProjectModelAsset[]> {
  const db = await database(LIBRARY);
  const models = await result<ProjectModelAsset[]>(db.transaction('models').objectStore('models').getAll());
  return models.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function loadLocalModelFiles(id: string): Promise<Record<string, Blob>> {
  const db = await database(LIBRARY);
  const files = await result<Record<string, Blob> | undefined>(
    db.transaction('assets').objectStore('assets').get(id)
  );
  if (!files) throw new Error('本机模型已移除，请重新打开模型库');
  return files;
}

export async function saveLocalModel(model: ProjectModelAsset, files: Record<string, Blob>) {
  const db = await database(LIBRARY);
  const tx = db.transaction(['models', 'assets'], 'readwrite');
  const done = completed(tx);
  try {
    tx.objectStore('models').add(model);
    tx.objectStore('assets').add(files, model.id);
  } catch (error) {
    tx.abort();
    await done.catch(() => undefined);
    throw error;
  }
  await done;
}

export async function deleteLocalModel(id: string) {
  const db = await database(LIBRARY);
  const tx = db.transaction(['models', 'assets'], 'readwrite');
  const done = completed(tx);
  tx.objectStore('models').delete(id);
  tx.objectStore('assets').delete(id);
  await done;
}
