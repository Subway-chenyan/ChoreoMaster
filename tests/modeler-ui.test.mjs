import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { chromium, expect } from '@playwright/test';
import { preview } from 'vite';
import {
  createManagedProject, listManagedProjects, loadManagedProject, resolveManagedProjectPath, saveManagedProject,
} from '../dist-electron/project-service.js';
import {
  getModelAsset, listModelAssets, materializeModelAsset, saveParametricModelAsset,
} from '../dist-electron/model-asset-service.js';

// 运行 npm run build:main 和 npm run build 后执行 node --test tests/modeler-ui.test.mjs。
// Chromium 只替代桌面壳，项目、模型及缩略图使用真实服务与独立临时目录。
test('桌面建模、保存回库、取消预览与项目放置相互隔离', { timeout: 60000 }, async t => {
  const storage = await mkdtemp(path.join(tmpdir(), 'cosstage-modeler-'));
  t.after(() => rm(storage, { recursive: true, force: true }));
  const server = await preview({ preview: { host: '127.0.0.1', port: 0 } });
  t.after(() => server.httpServer.close());
  const browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
    args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'],
  });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  let projectId;
  let projectWrites = 0;
  await page.exposeFunction('createProject', async name => {
    const created = await createManagedProject(storage, name);
    projectId = created.id;
    return created;
  });
  await page.exposeFunction('saveProject', async (id, document) => {
    const saved = await saveManagedProject(storage, id, document);
    projectWrites += 1;
    return saved;
  });
  await page.exposeFunction('listProjects', () => listManagedProjects(storage));
  await page.exposeFunction('listAssets', async () => (await listModelAssets(storage))
    .filter(asset => asset.origin === 'user').map(asset => ({ ...asset, thumbnailUrl: undefined })));
  await page.exposeFunction('readAsset', id => getModelAsset(storage, id));
  await page.exposeFunction('saveAsset', input => saveParametricModelAsset(storage, input));
  await page.exposeFunction('placeAsset', async (id, assetId, version) => {
    const data = await materializeModelAsset(storage, id, resolveManagedProjectPath(storage, id), assetId, version);
    // Chromium 中没有 Electron 文件协议。
    return { ...data, thumbnail: undefined, floorplan: undefined };
  });
  await page.addInitScript(storagePath => {
    const empty = async () => [];
    window.electronAPI = {
      isElectron: true,
      getAppVersion: async () => '1.8.0',
      update: { getState: async () => ({ status: 'idle' }), onStateChanged: () => () => {} },
      project: {
        list: window.listProjects, create: window.createProject, save: window.saveProject,
        listTemplates: empty, listRecoverySnapshots: empty, getSettings: async () => ({ storagePath }),
      },
      modelAssets: {
        list: window.listAssets, get: window.readAsset, saveParametric: window.saveAsset, materialize: window.placeAsset,
      },
    };
  }, storage);

  const button = name => page.getByRole('button', { name, exact: true });
  const press = key => page.keyboard.press(key);
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`);
  await button('新建项目').click();
  await page.getByPlaceholder('项目名称', { exact: true }).fill('测试编排');
  await press('Enter');
  await button('新建项目').waitFor();
  await button('道具管理').click();
  await button('打开 3D 资产库').click();
  await button('新建模型').click();
  await button('添加圆柱').click();
  await press('Control+d');
  await expect(page.getByLabel('部件名称')).toHaveValue('圆柱 2 副本');
  await press('Delete');
  await press('Control+z');
  await expect(page.getByLabel('部件名称')).toHaveValue('圆柱 2 副本');
  await press('Control+Shift+z');
  await expect(page.getByRole('navigation', { name: '部件列表' }).getByRole('button')).toHaveCount(2);
  await page.getByLabel('旋转 · 度 X').fill('90');
  await press('Enter');
  await button('贴地').click();
  await button('添加多边形挤出').click();
  await button('编辑轮廓 · 4 个顶点').click();
  await button('加点').click();
  const contour = page.getByRole('dialog', { name: '编辑挤出轮廓' });
  const coordinate = contour.locator('textarea');
  const point = await contour.locator('circle').nth(1).boundingBox();
  assert.ok(point);
  const before = await coordinate.inputValue();
  await page.mouse.move(point.x + point.width / 2, point.y + point.height / 2);
  await page.mouse.down();
  await page.mouse.move(point.x + point.width / 2, point.y - 30, { steps: 5 });
  await page.mouse.up();
  await expect(coordinate).not.toHaveValue(before);
  await button('应用轮廓').click();
  await button('俯视').click();
  await press('Escape');
  await button('继续编辑').click();
  await page.getByLabel('模型名称').fill('桌面建模验证');
  await press('Control+s');
  const place = button('放置桌面建模验证');
  await expect(place).toBeVisible({ timeout: 15000 });
  assert.equal(projectWrites, 1);
  await page.getByTitle('编辑', { exact: true }).click();
  await button('多边形挤出 3').click();
  await expect(button('编辑轮廓 · 5 个顶点')).toBeVisible();
  await press('Escape');
  await place.click();
  await button('取消 (Esc)').waitFor();
  await press('Escape');
  await expect(button('取消 (Esc)')).toHaveCount(0);
  await press('Control+s');
  await expect(page.getByText('保存成功', { exact: true })).toBeVisible();
  const cancelled = await loadManagedProject(storage, projectId);
  assert.deepEqual(cancelled.data.modelAssets, {});
  await button('关闭侧栏').click();
  await button('3D 资产库').click();
  await place.click();
  await button('取消 (Esc)').waitFor();
  await page.locator('.stage-surface').click();
  await expect(button('取消 (Esc)')).toHaveCount(0);
  await expect(page.getByText('已选 1', { exact: true })).toBeVisible();
  const writes = projectWrites;
  await press('Control+s');
  await expect.poll(() => projectWrites).toBeGreaterThan(writes);
  const { data } = await loadManagedProject(storage, projectId);
  assert.equal(data.performers.length, 1);
  assert.equal(data.frames.length, 1);
  const model = data.modelAssets[data.performers[0].modelAssetId];
  assert.equal(model.payload.recipe.parts[1].rotation.x, Math.PI / 2);
  assert.equal(model.payload.recipe.parts[2].geometry.points.length, 5);
  await expect(page.locator('#delete-confirmation-title')).toHaveCount(0);
  assert.deepEqual(errors, []);
});
