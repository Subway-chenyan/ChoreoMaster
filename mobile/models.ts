import type {
  GlbImportCommitInput,
  GlbImportSession,
  ParametricAssetSaveInput,
  ProjectModelAsset,
} from '../types';
import { GLB_TRIANGLE_WARNING_THRESHOLD, MAX_GLB_TRIANGLES, normalizeModelAsset } from '../types';
import { inspectGlb } from '../electron/glb-inspection';
import { newId } from './project-store';
import { MAX_MOBILE_PACKAGE_BYTES } from './project-package';

export async function inspectMobileGlb(file: File): Promise<GlbImportSession> {
  if (file.size > MAX_MOBILE_PACKAGE_BYTES) throw new Error('模型超过项目包 64 MB 上限');
  const header = new DataView(await file.slice(0, 20).arrayBuffer());
  if (
    header.byteLength !== 20 ||
    header.getUint32(0, true) !== 0x46546c67 ||
    header.getUint32(4, true) !== 2 ||
    header.getUint32(8, true) !== file.size ||
    header.getUint32(16, true) !== 0x4e4f534a ||
    header.getUint32(12, true) > file.size - 20
  )
    throw new Error('请选择完整的 GLB 2.0 模型');
  const source = await file.slice(20, 20 + header.getUint32(12, true)).text();
  const triangleCount = inspectGlb(JSON.parse(source.replace(/\0+$/, '').trim()));
  if (triangleCount > MAX_GLB_TRIANGLES) throw new Error('模型超过 100 万三角面');
  return {
    sessionId: newId(),
    fileName: file.name,
    sizeBytes: file.size,
    triangleCount,
    textureMaxDimension: 0,
    modelUrl: URL.createObjectURL(file),
    warnings: triangleCount > GLB_TRIANGLE_WARNING_THRESHOLD ? ['模型面数较多，手机上预览可能较慢。'] : [],
  };
}

async function digest(value: string | Blob) {
  const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : await value.arrayBuffer();
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function builtinModelSnapshot(asset: ProjectModelAsset) {
  const { id, intrinsicSize: size, payload } = asset;
  const modelRecipe = payload.kind === 'parametric' ? payload.recipe : undefined;
  return { ...asset, contentHash: await digest(JSON.stringify({ id, size, modelRecipe })) };
}

export async function mobileModel(
  input: ParametricAssetSaveInput | GlbImportCommitInput,
  glb?: File,
  existing: Record<string, Blob> = {}
) {
  const id = newId();
  const folder = 'assets/models/' + id + '/';
  const files: Record<string, Blob> = {};
  const add = async (url: string | undefined, name: string) => {
    if (!url || !url.startsWith('data:image/')) return;
    const path = folder + name;
    files[path] = await (await fetch(url)).blob();
    return { assetPath: path };
  };
  const thumbnail = await add(input.thumbnailDataUrl, 'thumbnail.png');
  const floorplan = await add(input.floorplanDataUrl, 'floorplan.png');
  let payload: ProjectModelAsset['payload'];
  if ('recipe' in input) {
    const recipe = structuredClone(input.recipe);
    for (const [i, part] of recipe.parts.entries()) {
      const texture = part.material.baseColorTexture;
      if (!texture) continue;
      const name = 'texture-' + i + '.png';
      const file = await add(texture.runtimeUrl, name);
      if (!file) {
        const original = existing[texture.assetPath];
        if (!original) throw new Error('缺少模型贴图，请重新选择');
        files[folder + name] = original;
      }
      part.material.baseColorTexture = { assetPath: folder + name, fileName: texture.fileName };
    }
    payload = { kind: 'parametric', recipe };
  } else {
    if (!glb) throw new Error('没有选择模型文件');
    const path = folder + 'model.glb';
    files[path] = glb;
    payload = { kind: 'glb', file: { assetPath: path, fileName: glb.name } };
  }
  const contentHash = await digest(
    JSON.stringify({
      name: input.name,
      tags: input.tags,
      usage: input.defaultUsage,
      size: input.intrinsicSize,
      bounds: 'bounds' in input ? input.bounds : undefined,
      recipe: payload.kind === 'parametric' ? payload.recipe : undefined,
      file: glb ? await digest(glb) : undefined,
    })
  );
  const model = normalizeModelAsset({
    ...input,
    id,
    payload,
    contentHash,
    thumbnail,
    floorplan,
    thumbnailVersion: thumbnail ? 1 : undefined,
    floorplanVersion: floorplan ? 1 : undefined,
  });
  if (!model) throw new Error('模型结构无效，未保存');
  return { model, files };
}
