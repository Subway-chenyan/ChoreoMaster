import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { zipSync, strToU8 } from 'fflate';
import 'fake-indexeddb/auto';
import {
  createMobileDocument,
  addActor,
  initialPositions,
  removeFormation,
  moveActors,
  nudgeActors,
  removeActors,
  duplicateFormation,
  changeFormationDuration,
  editHistory,
} from '../mobile/editor-model';
import {
  readProjectPackage,
  readRehearsalPackage,
  writeProjectPackage,
  parseMobileDocument,
  inspectPackage,
  validateAssetPath,
} from '../mobile/project-package';
import {
  saveMobileProject,
  loadMobileProject,
  listMobileProjects,
  deleteMobileProject,
} from '../mobile/project-store';
import { createLegacyUnitBoxAsset } from '../electron/model-asset-contract';
import { applyLayout, captureFormation, editTransition, reorderFormation, shiftStart, spacingWarnings } from '../mobile/choreography';
import { copySelection, pasteSelection } from '../mobile/clipboard';
import { inspectMobileGlb } from '../mobile/models';
import { createChoreographyDocument } from '../electron/project-document';
import { pinchViewport } from '../mobile/gestures';
import {
  DEFAULT_REHEARSAL_DISPLAY,
  MAX_PERFORMER_SCALE,
  MIN_LABEL_SCALE,
  loadRehearsalDisplay,
  saveRehearsalDisplay,
  rehearsalTransitionPaths,
} from '../mobile/rehearsal-display';
import {
  createManagedProject,
  saveManagedProject,
  exportProjectPackage,
  importProjectPackage,
} from '../dist-electron/project-service.js';

function fixture() {
  let doc = createMobileDocument('两端互通', () => 'f1');
  doc = addActor(doc, {
    id: 'p1',
    name: '主舞',
    label: 'A',
    color: '#38bdf8',
    shape: 'circle',
    type: 'performer',
  });
  doc = addActor(doc, {
    id: 'p2',
    name: '锁定演员',
    label: 'B',
    color: '#34d399',
    shape: 'circle',
    locked: true,
    type: 'performer',
  });
  doc.frames[0].positions.p1 = { x: 20, y: 30, z: 2 };
  doc.frames[0].rotations = { p1: 135 };
  doc.frames[0].notes = '开场注意灯光';
  doc = duplicateFormation(doc, 'f1', 'f2');
  doc.performerGroups = [{ id: 'g1', name: '主舞组', color: '#38bdf8', collapsed: false }];
  doc.performers[0].groupId = 'g1';
  doc.audioMarkers = [{ id: 'beat1', timeMs: 1000, label: '第一拍', color: '#ffffff' }];
  doc.musicAsset = 'assets/audio/rehearsal.wav';
  doc.musicName = 'rehearsal.wav';
  doc.transitions = [
    {
      id: 't1',
      fromFrameId: 'f1',
      toFrameId: 'f2',
      objectMotions: {
        p1: {
          pathType: 'bezier',
          controlPoints: [
            { x: 40, y: 20 },
            { x: 60, y: 80 },
          ],
          rotationMode: 'lerp',
          startRotation: 135,
          endRotation: 270,
        },
      },
    },
  ];
  doc.performerNotes = [
    {
      id: 'n1',
      performerId: 'p1',
      frameId: 'f1',
      content: '带道具入场',
      items: [],
      createdAt: 1,
      updatedAt: 1,
    },
  ];
  const model = createLegacyUnitBoxAsset();
  doc.modelAssets = { [model.id]: model };
  return doc;
}

test('desktop → mobile edit → desktop preserves shared document and binary assets', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'cosstage-mobile-'));
  try {
    const original = await createManagedProject(root, '两端互通');
    const doc = fixture();
    await saveManagedProject(root, original.id, doc);
    const payload = Buffer.from([82, 73, 70, 70, 0, 255, 128, 42]);
    await writeFile(path.join(original.path, 'assets/audio/rehearsal.wav'), payload);
    await mkdir(path.join(original.path, 'assets/models'), { recursive: true });
    await writeFile(path.join(original.path, 'assets/models/retained.glb'), payload);
    const desktopZip = path.join(root, 'desktop.zip');
    await exportProjectPackage(original.path, desktopZip);
    const mobile = await readProjectPackage(new Blob([await readFile(desktopZip)]));
    assert.deepEqual(mobile.warnings, []);
    assert.equal(mobile.document.frames[0].positions.p1.z, 2);
    const changed = moveActors(mobile.document, 'f1', [{ id: 'p1', pos: { x: 65, y: 45 } }]);
    const output = await writeProjectPackage(changed, mobile.assets);
    const mobileZip = path.join(root, 'mobile.zip');
    await writeFile(mobileZip, new Uint8Array(await output.arrayBuffer()));
    const imported = await importProjectPackage(root, mobileZip);
    assert.notEqual(imported.projectId, original.id);
    const saved = JSON.parse(await readFile(path.join(imported.projectPath, 'project.json'), 'utf8'));
    assert.deepEqual(saved.frames, changed.frames);
    assert.deepEqual(saved.performerGroups, changed.performerGroups);
    assert.deepEqual(saved.audioMarkers, changed.audioMarkers);
    assert.deepEqual(saved.transitions, changed.transitions);
    assert.deepEqual(saved.performerNotes, changed.performerNotes);
    assert.deepEqual(saved.modelAssets, changed.modelAssets);
    assert.deepEqual(await readFile(path.join(imported.projectPath, 'assets/audio/rehearsal.wav')), payload);
    assert.deepEqual(await readFile(path.join(imported.projectPath, 'assets/models/retained.glb')), payload);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('archives reject path traversal, truncation, corruption, oversized directory and future schemas', async () => {
  assert.throws(() => validateAssetPath('__proto__'), /路径/);
  const json = strToU8(JSON.stringify(fixture()));
  for (const unsafe of ['../escape', '/absolute', 'assets/../escape', 'assets\\escape']) {
    const zip = zipSync({ 'project.json': json, [unsafe]: strToU8('bad') });
    await assert.rejects(readProjectPackage(new Blob([zip])), /路径/);
  }
  const valid = zipSync({ 'project.json': json, 'assets/a': strToU8('payload') }, { level: 0 });
  await assert.rejects(readProjectPackage(new Blob([valid.slice(0, -9)])), /不完整/);
  const broken = valid.slice();
  broken[30 + 'project.json'.length + 10] ^= 1;
  await assert.rejects(readProjectPackage(new Blob([broken])), /校验失败/);
  const entries = Object.fromEntries(
    Array.from({ length: 501 }, (_, i) => [`assets/${i}`, new Uint8Array()])
  );
  assert.throws(() => inspectPackage(zipSync({ 'project.json': json, ...entries })), /数量/);
  const bomb = valid.slice();
  const view = new DataView(bomb.buffer);
  const central = view.getUint32(bomb.length - 6, true);
  view.setUint32(central + 24, 129 * 1024 * 1024, true);
  assert.throws(() => inspectPackage(bomb), /128 MB/);
  assert.throws(() => parseMobileDocument({ ...fixture(), version: '999.0' }), /更新版本/);
  assert.throws(
    () => parseMobileDocument({ ...fixture(), musicAsset: 'https://external.invalid/track.mp3' }),
    /路径/
  );
});

test('local project storage keeps assets across document-only saves and isolates imported IDs', async () => {
  const doc = fixture();
  const assets = { ['assets/audio/rehearsal.wav']: new Blob(['music']) };
  await saveMobileProject('original', doc, assets);
  await saveMobileProject('copy', doc, assets);
  await saveMobileProject('copy', { ...doc, name: '手机修改' });
  assert.equal((await loadMobileProject('original')).document.name, doc.name);
  const copy = await loadMobileProject('copy');
  assert.equal(copy.document.name, '手机修改');
  assert.equal(await copy.assets['assets/audio/rehearsal.wav'].text(), 'music');
  assert.equal((await listMobileProjects()).length, 2);
  await deleteMobileProject('copy');
  await assert.rejects(loadMobileProject('copy'), /找不到/);
  assert.equal((await listMobileProjects()).length, 1);
  await deleteMobileProject('original');
});

test('moves preserve elevation and lock state; history and formation timing remain reversible', () => {
  const doc = fixture();
  const moved = moveActors(doc, 'f1', [
    { id: 'p1', pos: { x: 80, y: 60 } },
    { id: 'p2', pos: { x: 99, y: 99 } },
  ]);
  assert.deepEqual(moved.frames[0].positions.p1, { x: 80, y: 60, z: 2 });
  assert.deepEqual(moved.frames[0].positions.p2, doc.frames[0].positions.p2);
  let history = editHistory({ past: [], present: doc, future: [] }, { type: 'commit', document: moved });
  history = editHistory(history, { type: 'undo' });
  assert.equal(history.present, doc);
  history = editHistory(history, { type: 'redo' });
  assert.equal(history.present, moved);
  const longer = changeFormationDuration(doc, 'f1', 7000);
  assert.equal(longer.frames[1].startTime, doc.frames[1].startTime + 3000);
  const removed = removeActors(doc, ['p1', 'p2']);
  assert.deepEqual(
    removed.performers.map((p) => p.id),
    ['p2']
  );
  assert.equal(removed.frames[0].positions.p1, undefined);
});

test('pinch zoom anchors the midpoint and respects bounds without touching document coordinates', () => {
  assert.deepEqual(
    pinchViewport(
      { scale: 1, offset: { x: 0, y: 0 } },
      [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
      ],
      [
        { x: -50, y: 0 },
        { x: 150, y: 0 },
      ]
    ),
    { scale: 2, offset: { x: -50, y: 0 } }
  );
  assert.equal(
    pinchViewport(
      { scale: 1, offset: { x: 0, y: 0 } },
      [
        { x: 0, y: 0 },
        { x: 10, y: 0 },
      ],
      [
        { x: 0, y: 0 },
        { x: 1000, y: 0 },
      ]
    ).scale,
    4
  );
});

test('asset write failure aborts the document write in the same transaction', async () => {
  const doc = fixture();
  await saveMobileProject('atomic', doc, {});
  const original = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (...args: Parameters<IDBObjectStore['put']>) {
    if (this.name === 'assets') throw new DOMException('Quota exceeded', 'QuotaExceededError');
    return original.apply(this, args);
  };
  try {
    await assert.rejects(
      saveMobileProject(
        'atomic',
        { ...doc, name: 'must not persist' },
        { 'assets/audio/rehearsal.wav': new Blob(['music']) }
      ),
      /Quota/
    );
  } finally {
    IDBObjectStore.prototype.put = original;
  }
  assert.equal((await loadMobileProject('atomic')).document.name, doc.name);
  await deleteMobileProject('atomic');
});

test('meter nudges preserve locks, elevation and group spacing at a boundary', () => {
  let doc = fixture();
  doc = addActor(doc, {
    id: 'p3',
    name: '群舞',
    label: 'C',
    color: '#fff',
    shape: 'circle',
    type: 'performer',
  });
  doc.frames[0].positions.p3 = { x: 40, y: 99, z: 3 };
  const moved = nudgeActors(doc, 'f1', ['p1', 'p2', 'p3'], 0.14, 0.8);
  assert.equal(moved.frames[0].positions.p1.x, 21); // 0.14m / 14m = 1%
  assert.equal(moved.frames[0].positions.p3.x, 41);
  assert.equal(moved.frames[0].positions.p1.y, 31); // Group stops together when p3 reaches 100%.
  assert.equal(moved.frames[0].positions.p3.y, 100);
  assert.equal(moved.frames[0].positions.p1.z, 2);
  assert.equal(moved.frames[0].positions.p3.z, 3);
  assert.deepEqual(moved.frames[0].positions.p2, doc.frames[0].positions.p2);
  assert.equal(nudgeActors(moved, 'f1', ['p1', 'p3'], 0, 0.1), moved);
  assert.equal(nudgeActors(doc, 'f1', ['p2'], 0.1, 0), doc);
  assert.equal(nudgeActors(doc, 'f1', ['missing'], 0.1, 0), doc);
  assert.equal(nudgeActors(doc, 'f1', ['p1'], NaN, 0), doc);
  const withGroupLock = {
    ...doc,
    performerGroups: doc.performerGroups.map((group) => ({ ...group, locked: true })),
  };
  assert.equal(nudgeActors(withGroupLock, 'f1', ['p1'], 0.1, 0), withGroupLock);
  const edge = nudgeActors(doc, 'f1', ['p1', 'p3'], 100, 0);
  assert.ok(Math.abs(edge.frames[0].positions.p3.x - (100 + (2 / 14) * 100)) < 1e-10);
  assert.equal(edge.frames[0].positions.p3.x - edge.frames[0].positions.p1.x, 20);
});

test('rehearsal imports only JSON and music, persists read-only mode and validates retained bytes', async () => {
  const doc = fixture();
  const json = strToU8(JSON.stringify(doc));
  const music = new Uint8Array([1, 2, 3, 4]);
  const files = {
    'project.json': json,
    [doc.musicAsset as string]: music,
    'assets/unused.glb': new Uint8Array([99, 98, 97]),
  };
  const archive = zipSync(files, { level: 0 });
  // 故意破坏被跳过模型的 CRC；排练不解压它，完整编辑导入仍会拒绝。
  const modelOffset = Buffer.from(archive).indexOf(Buffer.from([99, 98, 97]));
  assert.ok(modelOffset > 0);
  archive[modelOffset] = 96;
  const blob = new Blob([archive]);
  const rehearsal = await readRehearsalPackage(blob);
  assert.deepEqual(Object.keys(rehearsal.assets), [doc.musicAsset]);
  assert.deepEqual(rehearsal.document.frames, parseMobileDocument(doc).frames);
  assert.deepEqual(rehearsal.warnings, []);
  await assert.rejects(readProjectPackage(blob), /校验失败/);
  await saveMobileProject('rehearsal-only', rehearsal.document, rehearsal.assets, rehearsal.mode);
  const restored = await loadMobileProject('rehearsal-only');
  assert.equal(restored.mode, 'rehearsal');
  assert.deepEqual(restored.warnings, []);
  assert.deepEqual(Object.keys(restored.assets), [doc.musicAsset]);
  assert.deepEqual(new Uint8Array(await restored.assets[doc.musicAsset as string].arrayBuffer()), music);
  assert.equal((await listMobileProjects()).find((p) => p.id === 'rehearsal-only')?.mode, 'rehearsal');
  const missing = await readRehearsalPackage(new Blob([zipSync({ 'project.json': json })]));
  assert.equal(missing.warnings.length, 1);
  assert.match(missing.warnings[0], /音乐/);
  const corrupt = zipSync(files, { level: 0 });
  const audioOffset = Buffer.from(corrupt).indexOf(Buffer.from(music));
  assert.ok(audioOffset > 0);
  corrupt[audioOffset] = 77;
  await assert.rejects(readRehearsalPackage(new Blob([corrupt])), /校验失败/);
  await deleteMobileProject('rehearsal-only');
});

test('rehearsal display settings persist, clamp and fall back per field', () => {
  assert.deepEqual(loadRehearsalDisplay(null), DEFAULT_REHEARSAL_DISPLAY);
  assert.deepEqual(loadRehearsalDisplay('not json'), DEFAULT_REHEARSAL_DISPLAY);
  assert.deepEqual(loadRehearsalDisplay('42'), DEFAULT_REHEARSAL_DISPLAY);
  assert.deepEqual(
    loadRehearsalDisplay(JSON.stringify({ showNames: false, performerScale: 9, labelScale: -3, performerView: false })),
    { showNames: false, performerScale: MAX_PERFORMER_SCALE, labelScale: MIN_LABEL_SCALE, performerView: false }
  );
  assert.deepEqual(
    loadRehearsalDisplay(JSON.stringify({ performerScale: 'big', showNames: 'yes' })),
    { ...DEFAULT_REHEARSAL_DISPLAY, showNames: DEFAULT_REHEARSAL_DISPLAY.showNames }
  );
  const saved = JSON.parse(
    saveRehearsalDisplay({ showNames: true, performerScale: 42, labelScale: 0.1, performerView: true })
  );
  assert.equal(saved.performerScale, MAX_PERFORMER_SCALE);
  assert.equal(saved.labelScale, MIN_LABEL_SCALE);
  assert.deepEqual(loadRehearsalDisplay(JSON.stringify(saved)), {
    showNames: true,
    performerScale: MAX_PERFORMER_SCALE,
    labelScale: MIN_LABEL_SCALE,
    performerView: true,
  });
});


test('rehearsal paths follow the highlighted performer and only exist between formations', () => {
  const doc = fixture();
  doc.frames[0].startTime = 0;
  doc.frames[0].duration = 1000;
  doc.frames[1].startTime = 2000;
  doc.frames[1].duration = 1000;
  const paths = (time: number, id: string | null = 'p1') =>
    rehearsalTransitionPaths(time, doc.frames, doc.performers, doc.transitions ?? [], id);
  const snapshot = JSON.stringify(doc);
  assert.deepEqual(paths(999), []);
  assert.deepEqual(paths(2000), []);
  assert.deepEqual(paths(3000), []);
  assert.deepEqual(paths(1500, null), []);
  assert.deepEqual(paths(1500, 'missing'), []);
  const path = paths(1000)[0];
  assert.equal(path.performerId, 'p1');
  assert.deepEqual(path.start, doc.frames[0].positions.p1);
  assert.deepEqual(path.end, doc.frames[1].positions.p1);
  assert.deepEqual(path.controlPoints, doc.transitions?.[0].objectMotions.p1.controlPoints);
  assert.equal(path.pathType, 'bezier');
  assert.equal(paths(1500, 'p2')[0].pathType, 'linear');
  assert.equal(JSON.stringify(doc), snapshot);
  doc.frames[0].hiddenGroupIds = ['g1'];
  assert.deepEqual(paths(1500), []);
  delete doc.frames[1].positions.p2;
  assert.deepEqual(paths(1500, 'p2'), []);
});

test('80 人开场不重叠，排布保留高度、锁定对象和隐藏组', () => {
  const doc = fixture();
  const positions = Object.values(initialPositions(Array.from({ length: 80 }, (_, i) => ({
    ...doc.performers[0], id: String(i),
  }))));
  assert.equal(new Set(positions.map(p => p.x + ',' + p.y)).size, 80);
  assert.ok(positions.every(p => p.x > 0 && p.y > 0 && p.x < 100 && p.y < 100));
  const moved = applyLayout(doc, doc.frames[0], [], '左右镜像', 1);
  assert.deepEqual(moved.frames[0].positions.p1, { x: 80, y: 30, z: 2 });
  assert.deepEqual(moved.frames[0].positions.p2, doc.frames[0].positions.p2);
  doc.frames[0].positions.p2 = { x: 21, y: 30, z: 2 };
  assert.equal(spacingWarnings(doc, doc.frames[0], 0.5).length, 1);
  doc.frames[0].hiddenGroupIds = ['g1'];
  assert.equal(spacingWarnings(doc, doc.frames[0], 0.5).length, 0);
  assert.equal(applyLayout(doc, doc.frames[0], [], '左右镜像', 1), doc);
});

test('转场不越界，调序清理失效路径，音乐标记固定在拍点', () => {
  const doc = fixture();
  const [a, b] = doc.frames;
  const edited = editTransition(doc, a, b, { duration: 5000 });
  assert.equal(edited.transitions?.[0].duration, 2000);
  assert.equal(editTransition(doc, a, b, { actorId: 'p2', motion: null }), doc);
  const changed = shiftStart(edited, b.id, 4500);
  assert.equal(changed.transitions?.[0].duration, 500);
  assert.deepEqual(changed.audioMarkers, doc.audioMarkers);
  const swapped = reorderFormation(changed, a.id, 1);
  assert.deepEqual(swapped.frames.map(f => f.id), ['f2', 'f1']);
  assert.deepEqual(swapped.transitions, []);
  assert.deepEqual(doc.frames.map(f => f.id), ['f1', 'f2']);
  const note = doc.performerNotes![0];
  note.items = [{ id: 'lamp', type: 'carry', frameId: 'f2', name: '灯笼' }];
  assert.deepEqual(removeFormation(doc, 'f2').performerNotes?.[0].items, []);
});

test('跨项目粘贴重映射模型文件，保留目标同名素材，不携带音乐', () => {
  const doc = fixture();
  const model = Object.values(doc.modelAssets)[0];
  const path = 'assets/models/box/thumbnail.png';
  model.thumbnail = { assetPath: path };
  doc.performers[0].modelAssetId = model.id;
  const file = new Blob(['source']);
  const clip = copySelection('src', doc, { [path]: file, [doc.musicAsset!]: new Blob() }, doc.frames[0], ['p1']);
  const dest = fixture();
  const old = new Blob(['prior']);
  const result = pasteSelection('other', dest, dest.frames[0], { [path]: old }, clip);
  const added = result.document.performers.at(-1)!;
  assert.notEqual(added.id, 'p1');
  assert.notEqual(added.modelAssetId, model.id);
  const nextPath = result.document.modelAssets[added.modelAssetId!].thumbnail!.assetPath;
  assert.notEqual(nextPath, path);
  assert.equal(result.assets[path], old);
  assert.equal(result.assets[nextPath], file);
  assert.equal(Object.keys(result.assets).length, 2);
});

test('本机恢复点保存原有素材，编排 JSON 与桌面一致且不含文件', async () => {
  const original = fixture();
  const reset = createMobileDocument('重置', () => 'new');
  const path = original.musicAsset!;
  await saveMobileProject('restore', reset, { [path]: new Blob(['original']) }, undefined, {
    savedAt: 123, document: original,
  });
  const project = await loadMobileProject('restore');
  assert.deepEqual(project.recovery?.document, original);
  assert.equal(await project.assets[path].text(), 'original');
  assert.equal(project.document.name, reset.name);
  assert.equal('recovery' in (await listMobileProjects()).find(p => p.id === 'restore')!, false);
  await deleteMobileProject('restore');
  const json = createChoreographyDocument(original);
  assert.equal('musicAsset' in json || 'modelAssets' in json, false);
  assert.equal(json.format, 'cosstage-choreography');
  assert.deepEqual(parseMobileDocument(json).frames, original.frames);
  await assert.rejects(inspectMobileGlb(new File(['broken'], 'bad.glb')), /GLB 2.0/);
});

test('在播放头插入队形拆分停留或转场，不平移后续拍点', () => {
  const doc = fixture();
  const hold = captureFormation(doc, 1500, 'hold')!;
  assert.deepEqual(hold.document.frames.map(f => f.startTime), [0, 1500, 6000]);
  assert.deepEqual(hold.document.frames.map(f => f.duration), [1500, 2500, 4000]);
  assert.equal(hold.document.transitions?.[0].fromFrameId, 'hold');
  const gap = captureFormation(doc, 5000, 'gap')!;
  assert.deepEqual(gap.document.transitions, []);
  assert.equal(gap.frame.duration, 100);
  assert.notEqual(gap.frame.positions.p1.x, doc.frames[0].positions.p1.x);
  assert.equal(captureFormation(doc, 5999, 'discard'), undefined);
  assert.equal(doc.frames[0].duration, 4000);
});
