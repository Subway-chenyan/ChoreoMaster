import { Capacitor } from '@capacitor/core';
import { App as NativeApp } from '@capacitor/app';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';

export const isNativeAndroid = () => Capacitor.getPlatform() === 'android';
export async function shareProjectFile(
  blob: Blob,
  name: string,
  extension: 'zip' | 'json' | 'mp4' | 'webm' = 'zip'
): Promise<void> {
  const filename = `${name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').slice(0, 80) || 'CosStage'}.${extension}`;
  if (isNativeAndroid()) {
    const path = `exports/${Date.now()}-${filename}`;
    // 分块写缓存，避免视频整体转换为 Base64 时占满 WebView 内存。
    const chunk = 3 * 1024 * 1024;
    for (let offset = 0; offset < blob.size; offset += chunk) {
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () =>
          typeof reader.result === 'string'
            ? resolve(reader.result.split(',')[1])
            : reject(new Error('无法读取导出文件'));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob.slice(offset, offset + chunk));
      });
      const options = { directory: Directory.Cache, path, data };
      if (offset === 0) await Filesystem.writeFile({ ...options, recursive: true });
      else await Filesystem.appendFile(options);
    }
    const saved = await Filesystem.getUri({ directory: Directory.Cache, path });
    await Share.share({ title: name, files: [saved.uri], dialogTitle: '发送项目到电脑或保存到文件' });
    // 不立即删除：接收方可能在分享面板关闭后才读取；缓存由系统清理。
    return;
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
export async function onAndroidBack(handler: () => void): Promise<() => void> {
  if (!isNativeAndroid()) return () => undefined;
  const listener = await NativeApp.addListener('backButton', handler);
  return () => {
    void listener.remove();
  };
}

export async function minimizeAndroidApp(): Promise<void> {
  if (isNativeAndroid()) await NativeApp.minimizeApp();
}
