import * as THREE from 'three';
import type { ModelPart, ModelVector2, ModelVector3, ParametricModelRecipe } from '../types';
import { isSimplePolygon, MAX_PARAMETRIC_MODEL_PARTS } from '../electron/model-asset-contract.ts';
import { createPartGeometry } from './model-runtime.ts';

export interface ModelDraft {
  recipe: ParametricModelRecipe;
  name: string;
  tags: string;
  usage: 'prop' | 'platform';
}

export interface ModelSnapshot {
  draft: ModelDraft;
  selectedId: string | null;
}

export interface ModelHistory {
  past: ModelSnapshot[];
  present: ModelSnapshot;
  future: ModelSnapshot[];
  editGroup?: number;
}

// 配方和部件只做不可变更新。一次输入或拖动只占一条历史，纹理数据由快照共享。
export function recordModelEdit(history: ModelHistory, next: ModelSnapshot, editGroup?: number): ModelHistory {
  if (next.draft === history.present.draft) return history;
  const merge = editGroup !== undefined && editGroup === history.editGroup;
  return {
    past: merge ? history.past : [...history.past.slice(-49), history.present],
    present: next,
    future: [],
    editGroup,
  };
}

export function stepModelHistory(history: ModelHistory, direction: 'undo' | 'redo'): ModelHistory {
  const undo = direction === 'undo';
  const present = (undo ? history.past : history.future).at(-1);
  if (!present) return history;
  return {
    past: undo ? history.past.slice(0, -1) : [...history.past, history.present],
    present,
    future: undo ? [...history.future, history.present] : history.future.slice(0, -1),
  };
}

export function modelTree(parts: ModelPart[]) {
  const children = new Map<string | undefined, ModelPart[]>();
  for (const part of parts) {
    const siblings = children.get(part.parentId) ?? [];
    siblings.push(part);
    children.set(part.parentId, siblings);
  }
  const rows: { part: ModelPart; depth: number; ancestors: string[] }[] = [];
  function visit(id: string | undefined, ancestors: string[]) {
    for (const part of children.get(id) ?? []) {
      rows.push({ part, depth: ancestors.length, ancestors });
      visit(part.id, [...ancestors, part.id]);
    }
  }
  visit(undefined, []);
  return rows;
}

function vector({ x, y, z }: ModelVector3) {
  return new THREE.Vector3(x, y, z);
}

export function xyz({ x, y, z }: ModelVector3): ModelVector3 {
  return { x, y, z };
}

function worldMatrices(recipe: ParametricModelRecipe) {
  const root = new THREE.Matrix4().setPosition(vector(recipe.origin).negate());
  const matrices = new Map<string | undefined, THREE.Matrix4>([[undefined, root]]);
  for (const { part } of modelTree(recipe.parts)) {
    const { x, y, z } = part.rotation;
    const quaternion = new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z));
    const local = new THREE.Matrix4().compose(vector(part.position), quaternion, vector(part.scale));
    matrices.set(part.id, local.premultiply(matrices.get(part.parentId) ?? root));
  }
  return matrices;
}

function inverse(matrix?: THREE.Matrix4) {
  if (!matrix || matrix.determinant() === 0) throw new Error('父级缩放为零，请先调整缩放。');
  return matrix.clone().invert();
}

function partBounds(part: ModelPart, matrix: THREE.Matrix4) {
  const geometry = createPartGeometry(part);
  try {
    geometry.applyMatrix4(matrix);
    return new THREE.Box3().setFromBufferAttribute(geometry.getAttribute('position') as THREE.BufferAttribute);
  } finally {
    geometry.dispose();
  }
}

// 世界坐标中的位移要转换回父部件的局部坐标，不能直接给 position 加偏移量。
function offsetPart(part: ModelPart, parent: THREE.Matrix4 | undefined, delta: THREE.Vector3) {
  const local = delta.applyMatrix3(new THREE.Matrix3().setFromMatrix4(inverse(parent)));
  return { ...part, position: xyz(vector(part.position).add(local)) };
}

export function insertPart(recipe: ParametricModelRecipe, part: ModelPart, duplicate = false) {
  if (recipe.parts.length >= MAX_PARAMETRIC_MODEL_PARTS) {
    throw new Error(`最多可添加 ${MAX_PARAMETRIC_MODEL_PARTS} 个部件`);
  }
  const matrices = worldMatrices({ ...recipe, parts: [...recipe.parts, part] });
  const parent = matrices.get(part.parentId);
  const bounds = partBounds(part, matrices.get(part.id) ?? new THREE.Matrix4());
  const scene = new THREE.Box3();
  for (const item of recipe.parts) {
    const matrix = matrices.get(item.id);
    if (matrix) scene.union(partBounds(item, matrix));
  }
  const dx = scene.isEmpty() ? 0 : scene.max.x + 0.1 - bounds.min.x;
  const placed = offsetPart(part, parent, new THREE.Vector3(dx, duplicate ? 0 : -bounds.min.y, 0));
  return { ...recipe, parts: [...recipe.parts, placed] };
}

export function groundPart(recipe: ParametricModelRecipe, id: string) {
  const matrices = worldMatrices(recipe);
  const bounds = new THREE.Box3();
  for (const { part, ancestors } of modelTree(recipe.parts)) {
    const matrix = matrices.get(part.id);
    if (matrix && (part.id === id || ancestors.includes(id))) bounds.union(partBounds(part, matrix));
  }
  if (bounds.isEmpty() || Math.abs(bounds.min.y) < 1e-6) return recipe;
  const parts = recipe.parts.map(part => part.id !== id ? part :
    offsetPart(part, matrices.get(part.parentId), new THREE.Vector3(0, -bounds.min.y, 0)));
  return { ...recipe, parts };
}

// 解除父子关系也应保留世界姿态。非均匀缩放叠加旋转可能引入配方无法表示的剪切。
export function changeParent(recipe: ParametricModelRecipe, id: string, parentId?: string) {
  const target = recipe.parts.find(part => part.id === id);
  if (!target || target.parentId === parentId) return recipe;
  const row = modelTree(recipe.parts).find(item => item.part.id === parentId);
  if (parentId && (!row || id === parentId || row.ancestors.includes(id))) {
    throw new Error('不能选择自身或子部件作为父级。');
  }
  const matrices = worldMatrices(recipe);
  const world = matrices.get(id);
  if (!world) return recipe;
  const local = inverse(matrices.get(parentId)).multiply(world);
  const position = new THREE.Vector3();
  const rotation = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  local.decompose(position, rotation, scale);
  const check = new THREE.Matrix4().compose(position, rotation, scale);
  if (check.elements.some((v, i) => !Number.isFinite(v) || Math.abs(v - local.elements[i]) > 1e-6)) {
    throw new Error('当前缩放和旋转组合无法保持外形，请先统一父级三个方向的缩放。');
  }
  const next = { ...target, parentId, position: xyz(position), rotation: xyz(new THREE.Euler().setFromQuaternion(rotation)), scale: xyz(scale) };
  return { ...recipe, parts: recipe.parts.map(part => part.id === id ? next : part) };
}

export function removePart(recipe: ParametricModelRecipe, id: string) {
  const target = recipe.parts.find(part => part.id === id);
  if (!target) return recipe;
  let next = recipe;
  for (const part of recipe.parts) {
    if (part.parentId === id) next = changeParent(next, part.id, target.parentId);
  }
  return { ...next, parts: next.parts.filter(part => part.id !== id) };
}

export function parseContour(text: string): { points: ModelVector2[]; error?: string } {
  const points: ModelVector2[] = [];
  for (const [index, line] of text.split('\n').entries()) {
    if (!line.trim()) continue;
    const pair = line.split(/[,，]/).map(value => value.trim());
    if (pair.length !== 2 || pair.some(value => !value || !Number.isFinite(Number(value)))) {
      return { points, error: `第 ${index + 1} 行需要一对坐标，例如 0.5, -1` };
    }
    points.push({ x: Number(pair[0]), y: Number(pair[1]) });
  }
  if (points.length < 3) return { points, error: '轮廓至少需要 3 个顶点。' };
  if (new Set(points.map(p => `${p.x},${p.y}`)).size !== points.length) {
    return { points, error: '顶点不能重合，轮廓会自动闭合。' };
  }
  return isSimplePolygon(points) ? { points } : { points, error: '轮廓不能自交，且必须有足够的面积。' };
}
