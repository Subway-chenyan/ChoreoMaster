import { test, expect, type Page } from '@playwright/test';
import type { ProjectDocument } from '../../types';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const close = (page: Page) => button(page, '关闭面板').click();
async function create(page: Page) {
  await page.goto('/?mobile=1');
  await button(page, '新建编排').click();
  await page.getByLabel('初始演员人数').fill('6');
  await button(page, '进入舞台').click();
  await expect(page.locator('.stage-surface')).toBeVisible();
}
async function stored(page: Page) {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('cosstage-mobile');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const result = await new Promise<ProjectDocument>((resolve, reject) => {
      const request = db.transaction('projects').objectStore('projects').getAll();
      request.onsuccess = () => resolve(request.result[0].document);
      request.onerror = () => reject(request.error);
    });
    db.close();
    return result;
  });
}

test('横竖屏编辑排布、曲线、关键帧和拍点，预览不改写项目', async ({ page }, info) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await create(page);
  await button(page, '复制当前队形').click();
  await button(page, '排布').click();
  await page.screenshot({ path: info.outputPath('presets.png'), scale: 'css' });
  await button(page, '圆环').click();
  await button(page, '编辑时长与备注').click();
  await page.getByLabel('保持时长（秒）').fill('0.3');
  await close(page);
  await expect(page.getByText(/关键帧/)).toBeVisible();
  await button(page, '队形 1 开场').click();
  await button(page, '转场').click();
  await button(page, '贝塞尔曲线').click();
  await page.getByLabel('1 · X %').fill('42');
  await page.getByLabel('转场朝向').selectOption('lerp');
  await page.getByLabel('结束角度 °').fill('180');
  await page.setViewportSize({ width: 812, height: 375 });
  await page.screenshot({ path: info.outputPath('transition.png'), scale: 'css' });
  await close(page);
  await button(page, '时间轴与音乐标记').click();
  await page.getByLabel('定位时间（秒）').fill('2.3');
  await button(page, '在当前位置添加标记').click();
  await page.getByLabel('标记名称').fill('换位');
  await button(page, '0.5×').click();
  await page.getByLabel('区间循环').check();
  await close(page);
  await expect.poll(async () => (await stored(page)).audioMarkers?.[0]?.label).toBe('换位');
  const doc = await stored(page);
  expect(doc.audioMarkers?.[0]?.timeMs).toBe(2300);
  const motion = doc.transitions?.[0]?.objectMotions[doc.performers[0].id];
  expect(motion?.controlPoints?.[0].x).toBe(42);
  expect(motion?.endRotation).toBe(180);
  await button(page, '播放排练').click();
  await button(page, '暂停排练').click();
  expect(await stored(page)).toEqual(doc);
});

test('演员分组、个人事项、平台、舞台底图、模型与 JSON 导出', async ({ page }, info) => {
  await create(page);
  await button(page, '演员').click();
  await button(page, '全选').click();
  await button(page, '分组').click();
  await page.getByLabel('新组名称').fill('一组');
  await button(page, '新建并加入').click();
  await button(page, '备注').click();
  await button(page, '＋ 本队形备注').click();
  await page.getByLabel('个人备注', { exact: true }).fill('换手');
  await button(page, '添加事项').click();
  await page.getByLabel('事项名称').fill('灯笼');
  await button(page, '新建平台').click();
  await button(page, '添加').click();
  await page.screenshot({ path: info.outputPath('actors.png'), scale: 'css' });
  await button(page, '模型库').click();
  await page.getByRole('button', { name: /^标准方箱/ }).click();
  await button(page, '舞台').click();
  await button(page, '底图').click();
  await page.getByLabel('选择舞台素材').setInputFiles({
    name: 'stage.svg',
    mimeType: 'image/svg+xml',
    buffer: Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100" fill="#122336"/></svg>'
    ),
  });
  await expect(button(page, '移除底图')).toBeVisible();
  await close(page);
  await expect.poll(async () => (await stored(page)).stageConfig.depth).toBe(9);
  const doc = await stored(page);
  expect(doc.performers.filter((p) => p.groupId === doc.performerGroups[0].id)).toHaveLength(6);
  expect(doc.performerNotes?.[0].items[0].name).toBe('灯笼');
  expect(doc.performers.some((p) => p.propCategory === 'platform')).toBe(true);
  expect(doc.performers.at(-1)?.modelAssetId).toBe('builtin-standard-box');
  await button(page, '项目与分享').click();
  const download = page.waitForEvent('download');
  await button(page, '导出编排 JSON（不含素材）').click();
  expect((await download).suggestedFilename()).toMatch(/\.json$/);
  await close(page);
  await button(page, '返回项目库').click();
  await page.getByRole('button', { name: /^复制项目 / }).click();
  await expect(page.locator('.mobile-editor__title')).toContainText('副本');
});

test('短片 2D 导出并切换 3D 舞台', async ({ page }, info) => {
  await create(page);
  await button(page, '项目与分享').click();
  await button(page, '导出排练视频').click();
  await page.getByLabel('出点（秒）').fill('0.4');
  const download = page.waitForEvent('download', { timeout: 25000 });
  await button(page, '导出并分享视频').click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/\.(webm|mp4)$/);
  expect(await file.failure()).toBeNull();
  await close(page);
  await button(page, '切换到 3D 舞台').click();
  await expect(button(page, '3D 观察')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.mobile-three canvas')).toBeVisible();
  await expect(button(page, '模型库')).toBeVisible();
  await button(page, '3D 位移').click();
  await page.screenshot({ path: info.outputPath('three.png'), scale: 'css' });
  await button(page, '切换到 2D 舞台').click();
  await expect(page.locator('.stage-surface')).toBeVisible();
});

test('内置 ChinaJoy 模板能离线解析为独立项目', async ({ page }) => {
  await page.goto('/?mobile=1');
  await button(page, '新建编排').click();
  await page.getByLabel('起始模板').selectOption('chinajoy');
  await button(page, '进入舞台').click();
  await expect(page.locator('.mobile-editor')).toBeVisible({ timeout: 12000 });
  expect((await stored(page)).performers.length).toBeGreaterThan(0);
});

test('边排练边打拍点，重置和恢复后可撤销，离线重开保留原素材', async ({ page }) => {
  await create(page);
  await button(page, '播放排练').click();
  await button(page, '记下当前拍点').click();
  await expect(button(page, '暂停排练')).toBeVisible();
  await button(page, '暂停排练').click();
  await expect.poll(async () => (await stored(page)).audioMarkers?.length).toBe(1);
  await button(page, '舞台').click();
  await button(page, '底图').click();
  await page.getByLabel('选择舞台素材').setInputFiles({
    name: 'original.svg',
    mimeType: 'image/svg+xml',
    buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>'),
  });
  await expect(button(page, '移除底图')).toBeVisible();
  await close(page);
  await button(page, '项目与分享').click();
  await button(page, '保存恢复点').click();
  await button(page, '重置编排').click();
  await button(page, '确认重置').click();
  await expect.poll(async () => (await stored(page)).performers.length).toBe(0);
  await button(page, '返回项目库').click();
  await page.context().setOffline(true);
  await page.getByText('新的编排', { exact: true }).first().click();
  await button(page, '项目与分享').click();
  await page.getByRole('button', { name: /^恢复至/ }).click();
  await expect.poll(async () => (await stored(page)).performers.length).toBe(6);
  await button(page, '撤销').click();
  await expect.poll(async () => (await stored(page)).performers.length).toBe(0);
  await button(page, '重做').click();
  await button(page, '返回项目库').click();
  await page.getByText('新的编排', { exact: true }).first().click();
  await button(page, '舞台').click();
  await button(page, '底图').click();
  await expect(button(page, '移除底图')).toBeVisible();
  await expect(page.getByText(/缺少素材/)).toHaveCount(0);
});

test('3D 评委视角导出短片', async ({ page }) => {
  await create(page);
  await button(page, '项目与分享').click();
  await button(page, '导出排练视频').click();
  await page.getByLabel('导出视角').selectOption('judge');
  await page.getByLabel('出点（秒）').fill('0.2');
  const download = page.waitForEvent('download', { timeout: 25000 });
  await button(page, '导出并分享视频').click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/\.(webm|mp4)$/);
  expect(await file.failure()).toBeNull();
});

test('竖屏建模并跨项目离线放置本机模型', async ({ page }, info) => {
  await create(page);
  await button(page, '项目与分享').click();
  await button(page, '3D 模型库').click();
  await button(page, '新建模型').click();
  await page.getByLabel('模型名称').fill('舞台箱');
  await page.getByTitle('圆柱', { exact: true }).click();
  await page.screenshot({ path: info.outputPath('modeler.png'), scale: 'css' });
  await button(page, '保存到资产库').click();
  await expect(page.getByRole('button', { name: /^舞台箱/ })).toBeVisible({ timeout: 12000 });
  await close(page);
  await button(page, '返回项目库').click();
  await page.context().setOffline(true);
  await button(page, '新建编排').click();
  await button(page, '进入舞台').click();
  await button(page, '项目与分享').click();
  await button(page, '3D 模型库').click();
  await page.getByRole('button', { name: /^舞台箱.*本机库/ }).click();
  await expect(
    page
      .locator('.mobile-selection-bar')
      .or(page.getByText(/已选 1/))
      .first()
  ).toBeVisible();
});

test('使用指南离线可用，播放头新建队形后保留后续时间', async ({ page }) => {
  await page.goto('/?mobile=1');
  await expect(button(page, '使用指南与版本')).toBeVisible();
  await page.context().setOffline(true);
  await button(page, '使用指南与版本').click();
  await expect(page.getByText('跟音乐排练')).toBeVisible();
  await close(page);
  await button(page, '新建编排').click();
  await button(page, '进入舞台').click();
  await button(page, '复制当前队形').click();
  await button(page, '时间轴与音乐标记').click();
  await page.getByLabel('定位时间（秒）').fill('2.5');
  await button(page, '按当前站位插入队形').click();
  await expect(page.getByLabel('队形名称')).toHaveValue('队形 3');
  await close(page);
  await expect.poll(async () => (await stored(page)).frames.map((f) => f.startTime)).toEqual([0, 2500, 6000]);
});
