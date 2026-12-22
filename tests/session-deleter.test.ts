import * as fs from 'node:fs';
import * as os from 'node:os';
import * as nodePath from 'node:path';
import * as vm from 'node:vm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DshSessionManager,
  SessionDeleterServer,
  apply,
  validateSessionId,
} from '../src/index.js';

function createTempDshHome(): string {
  return fs.mkdtempSync(nodePath.join(os.tmpdir(), 'dsh-session-deleter-test-'));
}

function seedSession(
  dshHome: string,
  opts: {
    sessionId: string;
    nestedProjectDir?: string;
    title: string;
    cwd?: string;
    bodyBytes?: number;
    createdAt?: number;
    lastPromptAt?: number;
  }
): { sessionDir: string; cacheFile: string } {
  const sessionDir = opts.nestedProjectDir
    ? nodePath.join(dshHome, 'sessions', opts.nestedProjectDir, opts.sessionId)
    : nodePath.join(dshHome, 'sessions', opts.sessionId);
  fs.mkdirSync(sessionDir, { recursive: true });
  fs.writeFileSync(
    nodePath.join(sessionDir, 'log.jsonl'),
    'x'.repeat(opts.bodyBytes ?? 512),
    'utf8'
  );

  const cacheDir = nodePath.join(dshHome, 'storages', 'session_projcache', 'sessions');
  fs.mkdirSync(cacheDir, { recursive: true });
  const cacheFile = nodePath.join(cacheDir, `${opts.sessionId}.json`);
  fs.writeFileSync(
    cacheFile,
    JSON.stringify({
      version: 1,
      record: {
        identity: {
          formatVersion: 4,
          createdAt: opts.createdAt ?? 1_790_000_000_000,
          cwd: opts.cwd ?? 'D:\\demo\\workspace',
        },
        rows: {
          title: { ver: 1, seq: 1, val: opts.title },
          sessionListMetadata: {
            ver: 1,
            seq: 1,
            val: { blank: false, lastPromptAt: opts.lastPromptAt ?? 1_790_000_100_000 },
          },
        },
      },
    }),
    'utf8'
  );
  return { sessionDir, cacheFile };
}

function seedWorkspaceJson(
  dshHome: string,
  opts: {
    archivedSessionIds: string[];
    pinnedSessionIds?: string[];
    workspaces: Record<string, { title: string; path: string; sessionIds: string[] }>;
  }
): void {
  const dir = nodePath.join(dshHome, 'storages');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    nodePath.join(dir, 'workspace.json'),
    JSON.stringify({
      unit: 'workspace',
      global: {
        initialized: true,
        archivedSessionIds: opts.archivedSessionIds,
        pinnedSessionIds: opts.pinnedSessionIds ?? [],
      },
      tables: {
        workspaces: opts.workspaces,
      },
    }),
    'utf8'
  );
}

describe('dsh-session-deleter 独立插件验收测试', () => {
  let dshHome: string;
  let server: SessionDeleterServer | undefined;

  beforeEach(() => {
    dshHome = createTempDshHome();
  });

  afterEach(async () => {
    if (server) {
      await server.stop();
      server = undefined;
    }
    fs.rmSync(dshHome, { recursive: true, force: true });
  });

  it('1. listSessions 兼容顶层与项目嵌套目录，准确关联归档状态、标题与空间占用', () => {
    seedSession(dshHome, {
      sessionId: 'session-top-active',
      title: '顶层活跃会话',
      bodyBytes: 1000,
      lastPromptAt: 1_790_000_500_000,
    });
    seedSession(dshHome, {
      sessionId: 'session-nested-archived',
      nestedProjectDir: '--D-demo-proj--',
      title: '嵌套已归档会话',
      bodyBytes: 2048,
      lastPromptAt: 1_790_000_200_000,
    });
    seedWorkspaceJson(dshHome, {
      archivedSessionIds: ['session-nested-archived'],
      pinnedSessionIds: ['session-top-active'],
      workspaces: {
        'ws-1': {
          title: '演示工作区',
          path: 'D:\\demo\\proj',
          sessionIds: ['session-top-active', 'session-nested-archived'],
        },
      },
    });

    const mgr = new DshSessionManager({ dshHome });
    const result = mgr.listSessions();

    expect(result.summary.totalCount).toBe(2);
    expect(result.summary.activeCount).toBe(1);
    expect(result.summary.archivedCount).toBe(1);
    expect(result.summary.totalSizeBytes).toBeGreaterThan(3000);
    expect(result.summary.archivedSizeBytes).toBeGreaterThan(2000);

    expect(result.sessions[0]!.sessionId).toBe('session-top-active');
    expect(result.sessions[0]!.title).toBe('顶层活跃会话');
    expect(result.sessions[0]!.archived).toBe(false);
    expect(result.sessions[0]!.pinned).toBe(true);
    expect(result.sessions[0]!.workspaceTitle).toBe('演示工作区');

    expect(result.sessions[1]!.sessionId).toBe('session-nested-archived');
    expect(result.sessions[1]!.title).toBe('嵌套已归档会话');
    expect(result.sessions[1]!.archived).toBe(true);
  });

  it('2. deleteSession 先调用宿主 archiveSession({stopActivity:true}) 再彻底清理目录与缓存，保留同级会话', async () => {
    const a = seedSession(dshHome, {
      sessionId: 'session-to-delete',
      nestedProjectDir: '--D-demo-proj--',
      title: '待删会话',
      bodyBytes: 1024,
    });
    const b = seedSession(dshHome, {
      sessionId: 'session-keep',
      nestedProjectDir: '--D-demo-proj--',
      title: '保留会话',
      bodyBytes: 1024,
    });
    seedWorkspaceJson(dshHome, {
      archivedSessionIds: [],
      workspaces: {
        'ws-1': {
          title: '项目A',
          path: 'D:\\demo\\proj',
          sessionIds: ['session-to-delete', 'session-keep'],
        },
      },
    });

    const archiveCalls: Array<{ id: string; opts?: { stopActivity?: boolean } }> = [];
    const mgr = new DshSessionManager({
      dshHome,
      workspaceRegistry: {
        async archiveSession(id, opts) {
          archiveCalls.push({ id, opts });
        },
      },
    });

    const del = await mgr.deleteSession('session-to-delete');
    expect(del.ok).toBe(true);
    expect(del.archivedViaHost).toBe(true);
    expect(del.freedBytes).toBeGreaterThan(1024);
    expect(archiveCalls).toEqual([
      { id: 'session-to-delete', opts: { stopActivity: true } },
    ]);
    expect(fs.existsSync(a.sessionDir)).toBe(false);
    expect(fs.existsSync(a.cacheFile)).toBe(false);
    expect(fs.existsSync(b.sessionDir)).toBe(true);
    expect(fs.existsSync(b.cacheFile)).toBe(true);
  });

  it('3. 路径穿越防御拦截非法 sessionId 且不触碰目录外哨兵文件', async () => {
    const sentinel = nodePath.join(dshHome, 'sentinel.txt');
    fs.writeFileSync(sentinel, 'keep-me', 'utf8');
    const mgr = new DshSessionManager({ dshHome });

    for (const badId of ['', '../sentinel.txt', 'a/b', 'a\\b', '..']) {
      expect(() => validateSessionId(badId)).toThrow();
      await expect(mgr.deleteSession(badId)).rejects.toThrow();
    }
    expect(fs.existsSync(sentinel)).toBe(true);
  });

  it('4. deleteArchivedSessions 仅清空已归档会话，100% 保留活跃会话', async () => {
    const arch1 = seedSession(dshHome, {
      sessionId: 'session-arch-1',
      title: '旧归档1',
      bodyBytes: 600,
    });
    const arch2 = seedSession(dshHome, {
      sessionId: 'session-arch-2',
      nestedProjectDir: '--proj--',
      title: '旧归档2',
      bodyBytes: 800,
    });
    const active = seedSession(dshHome, {
      sessionId: 'session-active-keep',
      title: '正在使用',
      bodyBytes: 700,
    });
    seedWorkspaceJson(dshHome, {
      archivedSessionIds: ['session-arch-1', 'session-arch-2'],
      workspaces: {},
    });

    const mgr = new DshSessionManager({ dshHome });
    const res = await mgr.deleteArchivedSessions();

    expect(res.ok).toBe(true);
    expect(res.deletedCount).toBe(2);
    expect(res.failedCount).toBe(0);
    expect(res.freedBytes).toBeGreaterThan(1400);
    expect(fs.existsSync(arch1.sessionDir)).toBe(false);
    expect(fs.existsSync(arch2.sessionDir)).toBe(false);
    expect(fs.existsSync(active.sessionDir)).toBe(true);
    expect(fs.existsSync(active.cacheFile)).toBe(true);
  });

  it('5. HTTP API 完整支持 CORS、健康检查、列表、单删与批量清归档，并随 apply 卸载释放', async () => {
    seedSession(dshHome, { sessionId: 'session-http-arch', title: 'HTTP 归档' });
    seedSession(dshHome, { sessionId: 'session-http-live', title: 'HTTP 活跃' });
    seedWorkspaceJson(dshHome, {
      archivedSessionIds: ['session-http-arch'],
      workspaces: {},
    });

    const mgr = new DshSessionManager({ dshHome });
    server = new SessionDeleterServer(mgr);
    const { url } = await server.start(0);

    const optRes = await fetch(`${url}/api/sessions`, { method: 'OPTIONS' });
    expect(optRes.status).toBe(204);
    expect(optRes.headers.get('access-control-allow-origin')).toBe('*');

    const health = (await (await fetch(`${url}/api/health`)).json()) as {
      ok: boolean;
      plugin: string;
    };
    expect(health.ok).toBe(true);
    expect(health.plugin).toBe('dsh-session-deleter');

    const listJson = (await (await fetch(`${url}/api/sessions`)).json()) as {
      summary: { totalCount: number; archivedCount: number };
    };
    expect(listJson.summary.totalCount).toBe(2);
    expect(listJson.summary.archivedCount).toBe(1);

    const archRes = (await (
      await fetch(`${url}/api/sessions/delete-archived`, { method: 'POST' })
    ).json()) as { ok: boolean; deletedCount: number };
    expect(archRes.ok).toBe(true);
    expect(archRes.deletedCount).toBe(1);

    const delRes = (await (
      await fetch(`${url}/api/sessions/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: 'session-http-live' }),
      })
    ).json()) as { ok: boolean };
    expect(delRes.ok).toBe(true);

    const after = (await (await fetch(`${url}/api/sessions`)).json()) as {
      summary: { totalCount: number };
    };
    expect(after.summary.totalCount).toBe(0);

    // 验证 apply(ctx) effect 卸载
    const cleanups: Array<() => void | Promise<void>> = [];
    apply(
      {
        get: () => undefined,
        effect: (cb) => {
          const d = cb();
          if (typeof d === 'function') cleanups.push(d);
        },
      },
      { autoStart: false, dshHome }
    );
    expect(cleanups.length).toBe(1);
    await cleanups[0]!();
  });

  it('6. client.js 在 VM 沙箱正确注册 5 处扩展点且右键菜单含 danger=true 与 order=700', () => {
    const repoRoot = nodePath.resolve(import.meta.dirname, '..');
    const clientCode = fs.readFileSync(nodePath.join(repoRoot, 'client.js'), 'utf8');

    let loadedEntry: { id: string; factory: (req: (id: string) => unknown) => any } | undefined;
    const registeredSlots: Array<Record<string, any>> = [];
    const registeredMenus: Array<Record<string, any>> = [];

    const mockReact = {
      createElement: () => null,
      useState: (v: unknown) => [v, () => {}],
      useEffect: () => {},
      useCallback: (fn: unknown) => fn,
    };
    const mockSlots = {
      inject: (_name: string, fn: () => unknown) => fn(),
      register: (meta: Record<string, any>) => {
        registeredSlots.push(meta);
        return () => {};
      },
    };
    const mockContextMenus = {
      register: (entry: Record<string, any>) => {
        registeredMenus.push(entry);
        return () => {};
      },
      notify: () => {},
    };
    const mockWorkspaces = {
      archiveSession: async () => ({ ok: true }),
    };

    const sandbox = {
      window: {
        __ModuleLoader__: {
          load(entry: { id: string; factory: (req: (id: string) => unknown) => any }) {
            loadedEntry = entry;
          },
        },
      },
      document: {
        getElementById: () => null,
        createElement: () => ({ id: '', textContent: '' }),
        head: { appendChild: () => {} },
      },
      fetch: async () => ({ ok: true, json: async () => ({}) }),
      console,
      setTimeout,
      clearTimeout,
    };

    vm.runInNewContext(clientCode, sandbox, { filename: 'client.js' });
    expect(loadedEntry?.id).toBe('dsh-session-deleter');

    const mod = loadedEntry!.factory((id: string) => {
      if (id === 'react') return mockReact;
      throw new Error(`unexpected require: ${id}`);
    });
    expect(mod.inject).toEqual(['slots']);

    mod.apply({
      get: (k: string) => {
        if (k === 'slots') return mockSlots;
        if (k === 'contextMenus') return mockContextMenus;
        if (k === 'workspaces') return mockWorkspaces;
        return undefined;
      },
      effect: (cb: () => unknown) => cb(),
    });

    expect(registeredSlots.some((s) => s.name === 'contextMenu.icon' && s.key === 'dsh-session-deleter.trash')).toBe(true);
    expect(registeredSlots.some((s) => s.name === 'shell.overlay' && s.id === 'dsh-session-deleter-confirm')).toBe(true);
    expect(registeredSlots.some((s) => s.name === 'sidebar.panellist' && s.id === 'dsh-session-deleter' && s.label === '会话清理')).toBe(true);
    expect(registeredSlots.some((s) => s.name === 'main' && s.key === 'dsh-session-deleter')).toBe(true);
    expect(registeredSlots.some((s) => s.name === 'plugins.bundle.config' && s.key === 'dsh-session-deleter')).toBe(true);

    expect(registeredMenus.length).toBe(1);
    expect(registeredMenus[0]!.id).toBe('dsh-session-deleter.delete');
    expect(registeredMenus[0]!.target).toBe('session');
    expect(registeredMenus[0]!.order).toBe(700);
    const items = registeredMenus[0]!.resolve({
      sessionId: 'session-abc',
      displayTitle: '测试对话',
    });
    expect(items[0].label).toBe('彻底删除会话');
    expect(items[0].danger).toBe(true);
    expect(items[0].afterContent).toBe(true);
  });

  it('7. package.json、cordis.patch.yml 与 index.json 严格符合 DSH 官方规范', () => {
    const repoRoot = nodePath.resolve(import.meta.dirname, '..');
    const pkg = JSON.parse(fs.readFileSync(nodePath.join(repoRoot, 'package.json'), 'utf8')) as {
      name: string;
      version: string;
      dependencies: Record<string, string>;
      exports: Record<string, unknown>;
      dsh: { bundle: { patch: string }; client: { platform: string; inject: string[] } };
    };
    expect(pkg.name).toBe('dsh-session-deleter');
    expect(Object.keys(pkg.dependencies)).toHaveLength(0);
    expect(pkg.exports['./client']).toBe('./client.js');
    expect(pkg.dsh.client.platform).toBe('web');
    expect(pkg.dsh.client.inject).toContain('@deepseek-ai/dsh-client-ui-slots');

    const patchText = fs.readFileSync(nodePath.join(repoRoot, pkg.dsh.bundle.patch), 'utf8');
    expect(patchText).toContain('id: dsh-session-deleter');
    expect(patchText).toContain('port: 4319');

    const idxPath = nodePath.join(repoRoot, 'index.json');
    expect(fs.existsSync(idxPath)).toBe(true);
    const idx = JSON.parse(fs.readFileSync(idxPath, 'utf8')) as {
      format: number;
      plugins: Array<{
        name: string;
        versions: Array<{
          version: string;
          source: { type: string; url: string; commit: string };
        }>;
      }>;
    };
    expect(idx.format).toBe(1);
    expect(idx.plugins[0]!.name).toBe('dsh-session-deleter');
    expect(idx.plugins[0]!.versions[0]!.version).toBe(pkg.version);
    expect(idx.plugins[0]!.versions[0]!.source.type).toBe('git');
    expect(idx.plugins[0]!.versions[0]!.source.commit).toMatch(/^[0-9a-f]{40}$/);
  });
});
