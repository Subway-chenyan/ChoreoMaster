import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { chromium, expect } from '@playwright/test';
import { preview } from 'vite';
import {
  createManagedProject, listManagedProjects, loadManagedProject, saveManagedProject,
} from '../dist-electron/project-service.js';

// 运行 npm run build:main 和 npm run build 后执行 node --test tests/stage-3d-ui.test.mjs。
// Chromium 只替代桌面壳，项目读写使用真实服务与独立临时目录。
test('3D 舞台模型遮挡演员时本体、控制轴和多圈旋转互不串动', { timeout: 60000 }, async t => {
  const storage = await mkdtemp(path.join(tmpdir(), 'cosstage-stage-'));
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
  const name = '重叠回归';
  const { id } = await createManagedProject(storage, name);
  const positions = { prop: { x: 50, y: 55 }, left: { x: 45, y: 45 }, right: { x: 55, y: 45 }, free: { x: 30, y: 45 } };
  const actor = { type: 'performer', label: '人', shape: 'circle', color: '#ff0000', height: 1.8, width: 1.6 };
  await saveManagedProject(storage, id, {
    version: '3.0', name, musicName: null, musicAsset: null,
    performers: [
      { ...actor, id: 'left', name: '左后' }, { ...actor, id: 'right', name: '右后' },
      { ...actor, id: 'free', name: '无遮挡' },
      { id: 'prop', type: 'prop', name: '前景屏风', label: '门', shape: 'square',
        width: 5, depth: 0.8, height: 3.6, color: '#16a34a' },
    ],
    performerGroups: [], audioMarkers: [], stageConfig: { width: 20, depth: 11.25, ledContent: { type: 'none' } },
    frames: [
      { id: 'a', name: '起始队形', startTime: 0, duration: 1000, positions, rotations: { prop: 0 } },
      { id: 'b', name: '终点队形', startTime: 3000, duration: 1000, positions, rotations: { prop: 0 } },
    ],
  });
  let writes = 0;
  await page.exposeFunction('listProjects', () => listManagedProjects(storage));
  await page.exposeFunction('loadProject', () => loadManagedProject(storage, id));
  await page.exposeFunction('saveProject', async (_, document) => {
    await saveManagedProject(storage, id, document);
    writes += 1;
  });
  await page.addInitScript(storagePath => {
    const empty = async () => [];
    window.electronAPI = {
      isElectron: true, getAppVersion: async () => '1.8.0',
      update: { getState: async () => ({ status: 'idle' }), onStateChanged: () => () => {} },
      project: {
        list: window.listProjects, load: window.loadProject, save: window.saveProject,
        listTemplates: empty, listRecoverySnapshots: empty, getSettings: async () => ({ storagePath }),
      },
      modelAssets: { list: empty },
    };
  }, storage);
  const button = name => page.getByRole('button', { name, exact: true });
  const press = key => page.keyboard.press(key);
  const save = async () => {
    const previous = writes;
    await press('Control+s');
    await expect.poll(() => writes).toBeGreaterThan(previous);
    return (await loadManagedProject(storage, id)).data;
  };
  const openStage = async () => {
    await page.goto('http://127.0.0.1:' + server.httpServer.address().port + '/');
    await page.getByText(name, { exact: true }).click();
    await button('关闭侧栏').click();
    await button('3D').click();
    await page.getByText('终点队形', { exact: true }).last().click();
    await page.getByText('前景屏风', { exact: true }).first().waitFor();
    await page.waitForTimeout(800);
  };
  await openStage();
  const rect = await page.locator('canvas').first().boundingBox();
  assert.ok(rect);
  // 两名演员分别对齐屏风的左半边和红色 X 轴。使用同一像素起点可复现旧版误拖。
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2 - 20;
  await page.mouse.click(cx, cy);
  await press('w');
  await page.waitForTimeout(500);
  await page.mouse.click(cx - 18, cy);
  await press('Control+s');
  await expect(page.getByText('保存成功', { exact: true })).toBeVisible();
  assert.equal(writes, 0);
  for (const x of [cx + 18, cx - 18]) {
    await page.mouse.move(x, cy);
    await page.mouse.down();
    await page.mouse.move(x + 54, cy, { steps: 10 });
    await page.waitForTimeout(180);
    await page.mouse.up();
    const moved = (await save()).frames[1].positions;
    assert.deepEqual(moved.left, positions.left);
    assert.deepEqual(moved.right, positions.right);
    assert.ok(moved.prop.x > 55);
    await press('Control+z');
    await page.waitForTimeout(900);
  }
  await press('e');
  const input = page.getByLabel('道具旋转角度');
  const dial = page.getByLabel('连续旋转道具');
  await expect(input).toHaveValue('0');
  await dial.waitFor();
  await page.waitForTimeout(400);
  const circle = await dial.boundingBox();
  assert.ok(circle);
  const x = circle.x + circle.width / 2;
  const y = circle.y + circle.height / 2;
  await page.mouse.move(x + 66, y);
  await page.mouse.down();
  for (let i = 1; i <= 30; i++) {
    await page.mouse.move(x + 66 * Math.cos(i * Math.PI / 12), y + 66 * Math.sin(i * Math.PI / 12));
  }
  await page.mouse.up();
  await expect.poll(async () => Number(await input.inputValue())).toBeCloseTo(450, 0);
  const data = await save();
  assert.deepEqual(data.frames[1].positions, positions);
  assert.equal(data.transitions[0].objectMotions.prop.rotationMode, 'direct');
  await press('Control+z');
  await expect(input).toHaveValue('0');
  assert.equal((await save()).transitions.length, 0);
  await press('Control+Shift+z');
  await expect.poll(async () => Number(await input.inputValue())).toBeCloseTo(450, 0);
  await button('+90°').click();
  await expect.poll(async () => Number(await input.inputValue())).toBeCloseTo(540, 0);
  await input.fill('-630');
  await press('Enter');
  await expect(input).toHaveValue('-630');
  await input.fill('30');
  await press('Escape');
  await expect(input).toHaveValue('-630');
  const stored = await save();
  assert.equal(stored.frames[1].rotations.prop, -630);
  assert.deepEqual(stored.frames[1].positions, positions);
  assert.equal(stored.transitions[0].objectMotions.prop.rotationMode, 'direct');
  if (await button('吸附已关闭，快捷键 S').count()) await press('s');
  await page.mouse.move(x + 66, y);
  await page.mouse.down();
  for (let i = 1; i <= 18; i++) {
    await page.mouse.move(x + 66 * Math.cos(-i * Math.PI / 12), y + 66 * Math.sin(-i * Math.PI / 12));
  }
  await page.mouse.up();
  await expect(input).toHaveValue('-900');
  await press('Control+z');
  await expect(input).toHaveValue('-630');

  // 锁定前景后仍应挡住后排演员，无遮挡的演员继续允许拖动。
  stored.performers.find(item => item.id === 'prop').locked = true;
  stored.frames[1].rotations.prop = 0;
  await saveManagedProject(storage, id, stored);
  await openStage();
  await press('w');
  for (const start of [cx - 18, cx - 66]) {
    await page.mouse.move(start, cy);
    await page.mouse.down();
    await page.mouse.move(start - 45, cy, { steps: 8 });
    await page.mouse.up();
  }
  const locked = (await save()).frames[1].positions;
  assert.deepEqual(locked.prop, positions.prop);
  assert.deepEqual(locked.left, positions.left);
  assert.ok(locked.free.x < positions.free.x - 5);
  assert.deepEqual(errors, []);
});
