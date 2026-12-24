import type { ModelAssetErrorCode } from './model-asset-contract.js';

export class ModelAssetError extends Error {
  constructor(public readonly code: ModelAssetErrorCode, message: string) {
    super(message);
    this.name = 'ModelAssetError';
  }
}

export type GlbJson = {
  accessors?: { count?: number }[];
  buffers?: { uri?: string }[];
  bufferViews?: { buffer?: number; byteOffset?: number; byteLength?: number }[];
  images?: { uri?: string; bufferView?: number; mimeType?: string }[];
  meshes?: { primitives?: { indices?: number; attributes?: { POSITION?: number }; mode?: number }[] }[];
  nodes?: { mesh?: number; children?: number[] }[];
  scenes?: { nodes?: number[] }[];
  scene?: number;
};

function countPrimitiveTriangles(json: GlbJson, meshIndex: number): number {
  const mesh = json.meshes?.[meshIndex];
  if (!mesh?.primitives) return 0;
  return mesh.primitives.reduce((sum, primitive) => {
    const accessorIndex = primitive.indices ?? primitive.attributes?.POSITION;
    const count = accessorIndex === undefined ? 0 : json.accessors?.[accessorIndex]?.count ?? 0;
    const mode = primitive.mode ?? 4;
    if (mode === 4) return sum + Math.floor(count / 3);
    if (mode === 5 || mode === 6) return sum + Math.max(0, count - 2);
    return sum;
  }, 0);
}

export function inspectGlb(json: GlbJson): number {
  const externalUri = [...(json.buffers ?? []), ...(json.images ?? [])]
    .map((entry) => entry.uri)
    .find((uri) => typeof uri === 'string' && !uri.startsWith('data:'));
  if (externalUri) throw new ModelAssetError('GLB_EXTERNAL_RESOURCE', 'GLB 引用了外部文件，请导出为自包含 GLB');
  if (!json.meshes || json.meshes.length === 0) throw new ModelAssetError('GLB_INVALID', 'GLB 中没有可用网格');
  const scene = json.scenes?.[json.scene ?? 0];
  const roots = scene?.nodes ?? json.nodes?.map((_node, index) => index) ?? [];
  let triangles = 0;
  const visit = (nodeIndex: number, ancestors: Set<number>): void => {
    if (ancestors.has(nodeIndex)) throw new ModelAssetError('GLB_INVALID', 'GLB 节点层级存在循环');
    const node = json.nodes?.[nodeIndex];
    if (!node) return;
    if (node.mesh !== undefined) triangles += countPrimitiveTriangles(json, node.mesh);
    const nextAncestors = new Set(ancestors);
    nextAncestors.add(nodeIndex);
    node.children?.forEach((child) => visit(child, nextAncestors));
  };
  roots.forEach((root) => visit(root, new Set()));
  return triangles || json.meshes.reduce((sum, _mesh, index) => sum + countPrimitiveTriangles(json, index), 0);
}

