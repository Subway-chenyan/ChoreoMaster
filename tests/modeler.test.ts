import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import type { ModelPart, ParametricModelRecipe } from '../types.ts';
import { MAX_PARAMETRIC_MODEL_PARTS, normalizeParametricRecipe } from '../electron/model-asset-contract.ts';
import { createParametricModel, disposeModelObject } from '../utils/model-runtime.ts';
import {
  changeParent, groundPart, insertPart, modelTree, parseContour, recordModelEdit,
  removePart, stepModelHistory, type ModelHistory,
} from '../utils/modeler.ts';

function box(id: string, parentId?: string): ModelPart {
  return {
    id, name: id, parentId, position: { x: 0, y: 0.5, z: 0 }, scale: { x: 1, y: 1, z: 1 },
    rotation: { x: 0, y: 0, z: 0 }, geometry: { kind: 'box', width: 1, height: 1, depth: 1 },
    material: { color: '#64748b' },
  };
}

function recipe(...parts: ModelPart[]): ParametricModelRecipe {
  return { schemaVersion: 1, origin: { x: 0.3, y: 2, z: 0 }, parts };
}

function measure(data: ParametricModelRecipe, id: string) {
  const root = createParametricModel(data);
  try {
    root.updateMatrixWorld(true);
    const node = root.getObjectByName(id);
    assert.ok(node);
    return { bounds: new THREE.Box3().setFromObject(node, true), matrix: node.matrixWorld.clone() };
  } finally {
    disposeModelObject(root);
  }
}

test('插入部件按真实几何边界留白并贴地，复制保留层级和高度', () => {
  const first = box('A');
  first.scale.x = 4;
  first.rotation.y = Math.PI / 4;
  const a = recipe(first);
  const extrusion = box('B');
  extrusion.geometry = { kind: 'extrusion', height: 3, points: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }] };
  const b = insertPart(a, extrusion);
  const { bounds } = measure(b, 'B');
  assert.ok(Math.abs(bounds.min.y) < 1e-6);
  assert.ok(bounds.min.x > measure(a, 'A').bounds.max.x);
  const c = insertPart(b, box('C', 'A'), true);
  assert.equal(c.parts[2].parentId, 'A');
  assert.ok(measure(c, 'C').bounds.min.x > bounds.max.x);
  assert.equal(c.parts[2].position.y, 0.5);
  assert.equal(a.parts.length, 1);
  const full = recipe(...Array.from({ length: MAX_PARAMETRIC_MODEL_PARTS }, (_, i) => box(String(i))));
  assert.throws(() => insertPart(full, box('copy'), true), /最多/);
});

test('层级变更和删除父级保持姿态，拒绝循环、丢失父级和不可表达的剪切', () => {
  const parent = box('P');
  parent.rotation.z = Math.PI / 4;
  parent.scale = { x: 2, y: 2, z: 2 };
  const base = recipe(box('B', 'A'), box('A'), parent);
  const linked = changeParent(base, 'A', 'P');
  assert.deepEqual(modelTree(linked.parts).map(row => row.part.id), ['P', 'A', 'B']);
  assert.throws(() => changeParent(linked, 'P', 'B'), /子部件/);
  assert.throws(() => changeParent(linked, 'A', 'A'), /自身/);
  assert.throws(() => changeParent(linked, 'B', 'missing'), /父级/);
  const detached = removePart(linked, 'P');
  const before = measure(base, 'B').matrix.elements;
  for (const snapshot of [linked, detached]) {
    const after = measure(normalizeParametricRecipe(snapshot), 'B').matrix.elements;
    assert.ok(after.every((n, i) => Math.abs(n - before[i]) < 1e-6));
  }
  const skewed = { ...parent, scale: { x: 3, y: 1, z: 1 } };
  assert.throws(() => changeParent(recipe(skewed, box('C')), 'C', 'P'), /缩放/);
});

test('贴地按整个子树求最低点，换算到旋转父级后不改变水平位置', () => {
  const parent = box('P');
  parent.rotation.z = Math.PI / 6;
  const child = box('B', 'A');
  child.position.y = -3;
  const base = recipe(parent, box('A', 'P'), child);
  const before = measure(base, 'A').bounds;
  const next = groundPart(base, 'A');
  const after = measure(next, 'A').bounds;
  assert.ok(Math.abs(after.min.y) < 1e-6);
  assert.ok(Math.abs(after.min.x - before.min.x) < 1e-6);
  assert.equal(groundPart(next, 'A'), next);
});

test('未完成的输入、重复点和自交轮廓不可应用，支持中文逗号与负数', () => {
  const valid = parseContour(' -1， 0\n\n1, 0\n0,0.5');
  assert.equal(valid.error, undefined);
  assert.equal(valid.points.length, 3);
  for (const text of ['0,0\n1,0\n,1', '0,0\n1,0\n0,1\n3,', '0,0\n1,0\n0,1\n0,0', '0,0\n1,1\n0,1\n2,0']) {
    assert.ok(parseContour(text).error);
  }
});

test('连续输入合并撤销，恢复选中部件，分叉清空重做，历史上限为 50', () => {
  const draft = { recipe: recipe(box('A')), name: '原名', tags: '', usage: 'prop' as const };
  const base: ModelHistory = { past: [], present: { draft, selectedId: 'A' }, future: [] };
  const named = recordModelEdit(recordModelEdit(base, { draft: { ...draft, name: '新' }, selectedId: 'A' }, 1),
    { draft: { ...draft, name: '新名' }, selectedId: 'A' }, 1);
  assert.equal(named.past.length, 1);
  assert.equal(stepModelHistory(named, 'undo').present.draft, draft);
  const added = recordModelEdit(named, { draft: { ...draft, recipe: recipe(box('A'), box('B')) }, selectedId: 'B' });
  const undone = stepModelHistory(added, 'undo');
  assert.equal(undone.present.selectedId, 'A');
  assert.equal(stepModelHistory(undone, 'redo').present.selectedId, 'B');
  let state = undone;
  for (let i = 0; i < 60; i += 1) {
    state = recordModelEdit(state, { draft: { ...draft, name: String(i) }, selectedId: 'A' });
  }
  assert.equal(state.past.length, 50);
  assert.equal(state.future.length, 0);
});
