import React, { lazy, Suspense, useEffect, useRef, useState } from 'react';
import {
  ArrowDownToLine,
  ArrowUpRight,
  Check,
  Copy,
  ChevronRight,
  FolderOpen,
  CircleHelp,
  Plus,
  Smartphone,
  Trash2,
} from 'lucide-react';
import { createMobileDocument, initialPositions } from '../../mobile/editor-model';
import {
  deleteMobileProject,
  listMobileProjects,
  loadMobileProject,
  newId,
  saveMobileProject,
  type MobileProjectMeta,
} from '../../mobile/project-store';
import {
  getMissingAssets,
  readRehearsalPackage,
  rehearsalWarnings,
  parseMobileDocument,
  readProjectPackage,
  type PortableProject,
  MAX_MOBILE_PACKAGE_BYTES,
} from '../../mobile/project-package';
import { onAndroidBack, minimizeAndroidApp } from '../../mobile/native';
import { MobileSheet } from './MobileSheet';
import { APP_VERSION } from '../AppVersionBadge';
import { AndroidDownload } from '../AndroidDownload';
import { bundledProductReleaseHistory } from '../../utils/release-history';
import './mobile.css';
const MobileRehearsal = lazy(() => import('./MobileRehearsal'));
import MobileEditor from './MobileEditor';
export const ACTOR_COLORS = ['#38bdf8', '#f472b6', '#a78bfa', '#34d399', '#fbbf24', '#fb923c'];

export default function MobileApp() {
  const [projects, setProjects] = useState<MobileProjectMeta[]>([]);
  const [active, setActive] = useState<{ id: string; project: PortableProject } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [help, setHelp] = useState(false);
  const [checkVersion, setCheckVersion] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [template, setTemplate] = useState(false);
  const [name, setName] = useState('新的编排');
  const [actorCount, setActorCount] = useState(8);
  const rehearsalInput = useRef<HTMLInputElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const refresh = async () => {
    try {
      setProjects(await listMobileProjects());
    } catch {
      setError('无法打开本机项目库，请检查存储空间或浏览器隐私设置。');
    }
  };
  useEffect(() => {
    void refresh();
  }, []);
  useEffect(() => {
    if (active) return;
    let disposed = false;
    let remove: (() => void) | undefined;
    void onAndroidBack(() => {
      if (busy) return;
      if (createOpen || deleteId || help) {
        setHelp(false);
        setCheckVersion(false);
        setCreateOpen(false);
        setDeleteId(null);
      } else void minimizeAndroidApp();
    }).then((cleanup) => {
      if (disposed) cleanup();
      else remove = cleanup;
    });
    return () => {
      disposed = true;
      remove?.();
    };
  }, [active, busy, createOpen, deleteId, help]);
  const run = async (operation: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await operation();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '操作失败，请重试');
    } finally {
      setBusy(false);
    }
  };
  const saveCopy = async (source: PortableProject, name: string) => {
    const id = newId();
    const project = { ...source, document: { ...source.document, name } };
    await saveMobileProject(id, project.document, project.assets, project.mode, project.recovery);
    setCreateOpen(false);
    setQuery('');
    setActive({ id, project });
  };
  const create = () =>
    run(async () => {
      if (template) {
        const response = await fetch('./templates/chinajoy-v1.zip');
        if (!response.ok) throw new Error('模板暂时无法读取');
        return saveCopy(await readProjectPackage(await response.blob(), 'ChinaJoy'), name.trim());
      }
      const document = createMobileDocument(name, newId);
      document.performers = Array.from({ length: actorCount }, (_, i) => ({
        id: newId(),
        name: `演员 ${i + 1}`,
        label: `${i + 1}`,
        shape: 'circle',
        color: ACTOR_COLORS[Math.floor(i / 4) % ACTOR_COLORS.length],
        type: 'performer',
      }));
      document.frames[0].positions = initialPositions(document.performers);
      await saveCopy({ document, assets: {}, warnings: [] }, document.name);
      void navigator.storage?.persist?.().catch(() => undefined);
    });
  const importFile = (file?: File, rehearsal = false) =>
    run(async () => {
      if (!file) return;
      if (file.size > MAX_MOBILE_PACKAGE_BYTES) throw new Error('移动端导入文件不能超过 64 MB');
      let project: PortableProject;
      if (file.name.toLowerCase().endsWith('.json')) {
        const document = parseMobileDocument(
          JSON.parse(await file.text()),
          file.name.replace(/\.json$/i, '')
        );
        project = {
          document,
          assets: {},
          warnings: ['已导入编排 JSON。音乐和素材需要完整项目包。', ...getMissingAssets(document, {})],
        };
      } else
        project = await (rehearsal ? readRehearsalPackage : readProjectPackage)(
          file,
          file.name.replace(/\.(zip|choreo)$/i, '')
        );
      if (rehearsal) {
        project.mode = 'rehearsal';
        project.warnings = rehearsalWarnings(project.document, project.assets);
      }
      const id = newId();
      await saveMobileProject(id, project.document, project.assets, project.mode, project.recovery);
      setActive({ id, project });
    });
  const filtered = projects.filter((project) =>
    project.name.toLowerCase().includes(query.trim().toLowerCase())
  );
  if (active)
    return (
      <Suspense fallback={<div className="mobile-loading">正在打开舞台…</div>}>
        {active.project.mode === 'rehearsal' ? (
          <MobileRehearsal
            project={active.project}
            onExit={() => {
              setActive(null);
              void refresh();
            }}
          />
        ) : (
          <MobileEditor
            key={active.id}
            id={active.id}
            initial={active.project}
            onExit={() => {
              setActive(null);
              void refresh();
            }}
          />
        )}
      </Suspense>
    );
  return (
    <main className="mobile-app mobile-library">
      <header className="mobile-brand">
        <span className="mobile-brand__mark">
          <Smartphone size={22} />
        </span>
        <strong>
          CosStage <small>随身舞台</small>
        </strong>
        <span className="mobile-local">
          <Check size={13} /> 本机项目
        </span>
        <button className="mobile-icon" aria-label="使用指南与版本" onClick={() => setHelp(true)}>
          <CircleHelp size={20} />
        </button>
      </header>
      <section className="mobile-library__intro">
        <p className="mobile-eyebrow">从灵感，到每一个站位</p>
        <h1>
          我的编排<span>。</span>
        </h1>
        <p>排练现场随时调整，带回电脑继续创作。</p>
      </section>
      <div className="mobile-library__actions">
        <button className="mobile-primary" onClick={() => setCreateOpen(true)} disabled={busy}>
          <Plus size={20} /> 新建编排
        </button>
        <button className="mobile-secondary" onClick={() => input.current?.click()} disabled={busy}>
          <ArrowDownToLine size={20} /> 导入项目
        </button>
      </div>
      <button
        className="mobile-rehearsal-import mobile-secondary"
        disabled={busy}
        onClick={() => rehearsalInput.current?.click()}
      >
        <Smartphone size={20} />
        <span>
          <strong>团员排练 · 导入编排包</strong>
          <small>只读查看队形与备注，仅载入编排和音乐</small>
        </span>
        <ChevronRight size={20} />
      </button>
      <input
        ref={rehearsalInput}
        className="sr-only"
        type="file"
        accept=".zip,.choreo,.json,application/zip,application/json"
        aria-label="导入团员排练包"
        onChange={(event) => {
          void importFile(event.target.files?.[0], true);
          event.target.value = '';
        }}
      />
      <input
        ref={input}
        className="sr-only"
        type="file"
        accept=".zip,.choreo,.json,application/zip,application/json"
        aria-label="导入桌面项目包"
        onChange={(event) => {
          void importFile(event.target.files?.[0]);
          event.target.value = '';
        }}
      />
      {error && !createOpen && (
        <div className="mobile-error" role="alert">
          {error}
          <button onClick={() => setError('')}>关闭</button>
        </div>
      )}
      {busy && (
        <p role="status" className="mobile-muted">
          正在读取项目，请稍候…
        </p>
      )}
      <div className="mobile-projects">
        <div className="mobile-section-heading">
          <h2>最近编辑</h2>
          <span>{projects.length} 个项目</span>
        </div>
        {projects.length > 0 && (
          <input
            className="mobile-search"
            aria-label="搜索项目"
            type="search"
            placeholder="按编排名搜索"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        )}
        {projects.length > 0 && !filtered.length && <p className="mobile-muted">没有匹配的编排。</p>}
        <section className="mobile-project-list" aria-label="本机项目列表">
          {filtered.map((project, index) => (
            <article className="mobile-project-card" key={project.id}>
              <button
                className="mobile-project-card__open"
                disabled={busy}
                onClick={() =>
                  void run(async () =>
                    setActive({ id: project.id, project: await loadMobileProject(project.id) })
                  )
                }
              >
                <span
                  className="mobile-project-art"
                  style={
                    { '--project-color': ACTOR_COLORS[index % ACTOR_COLORS.length] } as React.CSSProperties
                  }
                >
                  <i />
                  <i />
                  <i />
                  <i />
                  <i />
                  <i />
                </span>
                <span className="mobile-project-card__info">
                  <strong>{project.name}</strong>
                  <span>
                    {project.mode === 'rehearsal' ? '只读排练 · ' : ''}
                    {project.actors} 位演员 · {project.formations} 个队形
                  </span>
                  <small>
                    {new Date(project.updatedAt).toLocaleString('zh-CN', {
                      month: 'numeric',
                      day: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </small>
                </span>
                <ChevronRight size={18} />
              </button>
              <button
                className="mobile-icon"
                aria-label={'复制项目 ' + project.name}
                disabled={busy}
                onClick={() =>
                  void run(async () => saveCopy(await loadMobileProject(project.id), project.name + ' 副本'))
                }
              >
                <Copy size={17} />
              </button>
              <button
                className="mobile-project-card__delete mobile-icon"
                aria-label={`删除项目 ${project.name}`}
                disabled={busy}
                onClick={() => setDeleteId(project.id)}
              >
                <Trash2 size={17} />
              </button>
            </article>
          ))}
          {projects.length === 0 && (
            <div className="mobile-empty">
              <FolderOpen size={36} />
              <h3>第一场演出，从这里开始</h3>
              <p>
                新建编排，或从电脑导入完整项目包。
                <br />
                编辑内容会自动保存在本机。
              </p>
            </div>
          )}
        </section>
      </div>
      <aside className="mobile-transfer-note">
        <ArrowUpRight size={22} />
        <div>
          <strong>一份项目，两端接力</strong>
          <p>电脑导出 .zip 项目包，在这里导入。修改后用“分享项目包”带回电脑，音乐和素材一起走。</p>
          <small>离线可用 · 导入上限 64 MB · 卸载前请导出备份</small>
        </div>
      </aside>
      {help && (
        <MobileSheet
          title="使用指南与版本"
          onClose={() => {
            setHelp(false);
            setCheckVersion(false);
          }}
        >
          <div className="mobile-form">
            <strong>排好第一段走位</strong>
            <p className="mobile-muted">
              先在「舞台」设置实际宽度、纵深和侧台。点「排布」快速成阵，点「间距」检查站得过近的演员。
            </p>
            <p className="mobile-muted">
              双指缩放舞台，长按演员编辑。点「多选」选中一组，切回「移动」拖动整组。选中后可用方向键微调。
            </p>
            <strong>跟音乐排练</strong>
            <p className="mobile-muted">
              点音符导入音乐。播放时点旗标记拍，点时间读数打开时间轴，将队形对齐到标记，也能慢放和区间循环。
            </p>
            <p className="mobile-muted">
              两段队形间留出时间，再点「转场」调整路线。时间轴可把播放头处的站位插成新队形。
            </p>
            <strong>交给团员和电脑</strong>
            <p className="mobile-muted">
              点顶部项目名可保存恢复点、分享完整项目包或导出视频。团员在首页选择只读排练。仅导出 JSON
              会省略素材。
            </p>
            <strong>CosStage · v{APP_VERSION}</strong>
            {checkVersion ? (
              <AndroidDownload />
            ) : (
              <button className="mobile-secondary" onClick={() => setCheckVersion(true)}>
                联网检查安卓版
              </button>
            )}
            <details>
              <summary>查看版本记录</summary>
              {bundledProductReleaseHistory(APP_VERSION).history.releases.map((item) => (
                <p className="mobile-muted" key={item.version}>
                  <b>
                    v{item.version} · {item.title}
                  </b>
                  <br />
                  {item.summary}
                </p>
              ))}
            </details>
          </div>
        </MobileSheet>
      )}
      {createOpen && (
        <MobileSheet
          title="新建编排"
          onClose={() => {
            if (!busy) setCreateOpen(false);
          }}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void create();
            }}
            className="mobile-form"
          >
            <label>
              编排名
              <input value={name} maxLength={80} required onChange={(e) => setName(e.target.value)} />
            </label>
            <label>
              起始模板
              <select
                value={template ? 'chinajoy' : 'blank'}
                onChange={(e) => setTemplate(e.target.value === 'chinajoy')}
              >
                <option value="blank">空白舞台</option>
                <option value="chinajoy">ChinaJoy · 舞台、LED 与道具</option>
              </select>
            </label>
            {!template && (
              <>
                <label>
                  初始演员人数
                  <input
                    type="number"
                    min={0}
                    max={80}
                    value={actorCount}
                    onChange={(e) => setActorCount(Math.max(0, Math.min(80, Number(e.target.value) || 0)))}
                  />
                </label>
                <p className="mobile-muted">默认舞台 14 × 8 米，可在舞台设置中修改。</p>
              </>
            )}
            {error && <p role="alert">{error}</p>}
            <button disabled={busy || !name.trim()} className="mobile-primary">
              {busy ? '正在创建…' : '进入舞台'}
            </button>
          </form>
        </MobileSheet>
      )}
      {deleteId && (
        <MobileSheet
          title="删除本机项目？"
          onClose={() => {
            if (!busy) setDeleteId(null);
          }}
        >
          <p>项目和本机素材将被删除，无法撤销。电脑上的原项目不受影响，请确认已导出需要的备份。</p>
          <div className="mobile-button-row">
            <button className="mobile-secondary" onClick={() => setDeleteId(null)}>
              保留项目
            </button>
            <button
              className="mobile-danger"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await deleteMobileProject(deleteId);
                  setDeleteId(null);
                  await refresh();
                })
              }
            >
              删除项目
            </button>
          </div>
        </MobileSheet>
      )}
    </main>
  );
}
