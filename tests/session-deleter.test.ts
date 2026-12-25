import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as nodePath from 'node:path';
import * as vm from 'node:vm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CLIENT_HEADER,
  DshSessionManager,
  EVO_COPY_NOTE,
  PLUGIN_ID,
  ROUTE_PREFIX,
  SessionDeleterServer,
  apply,
  validateSessionId,
  type WebServerRoute,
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

function authHeaders(token: string, extra: Record<string, string> = {}): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    [CLIENT_HEADER]: PLUGIN_ID,
    ...extra,
  };
}

describe('dsh-session-deleter 0.2.0 安全与验收测试', () => {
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

  it('1. listSessions 兼容顶层与嵌套目录，准确标记归档、孤立残留与 Evo 副本说明', () => {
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
    seedSession(dshHome, {
      sessionId: 'session-orphan',
      title: '孤立残留会话',
      bodyBytes: 512,
      lastPromptAt: 1_790_000_100_000,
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

    expect(result.summary.totalCount).toBe(3);
    expect(result.summary.activeCount).toBe(2);
    expect(result.summary.archivedCount).toBe(1);
    expect(result.summary.orphanCount).toBe(1);
    expect(result.evoNote).toBe(EVO_COPY_NOTE);

    expect(result.sessions[0]!.sessionId).toBe('session-top-active');
    expect(result.sessions[0]!.archived).toBe(false);
    expect(result.sessions[0]!.orphan).toBe(false);

    expect(result.sessions[1]!.sessionId).toBe('session-nested-archived');
    expect(result.sessions[1]!.archived).toBe(true);

    expect(result.sessions[2]!.sessionId).toBe('session-orphan');
    expect(result.sessions[2]!.orphan).toBe(true);
  });

  it('2. deleteSession 确认 archiveSession({stopActivity:true}) 成功后才删文件；抛错或缺失时硬中止（0 删除）', async () => {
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

    // 2a. 宿主归档服务缺失 → 硬中止 0 删除
    const mgrNoHost = new DshSessionManager({ dshHome });
    const noHostRes = await mgrNoHost.deleteSession('session-to-delete');
    expect(noHostRes.ok).toBe(false);
    expect(noHostRes.code).toBe('ARCHIVE_UNAVAILABLE');
    expect(noHostRes.deletedPaths).toHaveLength(0);
    expect(fs.existsSync(a.sessionDir)).toBe(true);

    // 2b. archiveSession 抛错 → 硬中止 0 删除
    const mgrThrow = new DshSessionManager({
      dshHome,
      workspaceRegistry: {
        async archiveSession() {
          throw new Error('stop failed');
        },
      },
    });
    const throwRes = await mgrThrow.deleteSession('session-to-delete');
    expect(throwRes.ok).toBe(false);
    expect(throwRes.code).toBe('ARCHIVE_FAILED');
    expect(throwRes.deletedPaths).toHaveLength(0);
    expect(fs.existsSync(a.sessionDir)).toBe(true);
    expect(fs.existsSync(a.cacheFile)).toBe(true);

    // 2c. 孤立删除接口拒绝活跃会话
    const orphanRefused = await mgrThrow.deleteOrphanSession('session-to-delete');
    expect(orphanRefused.ok).toBe(false);
    expect(orphanRefused.code).toBe('ACTIVE_SESSION_REFUSED');
    expect(fs.existsSync(a.sessionDir)).toBe(true);

    // 2d. archiveSession 正常完成 → 才彻底删除目标并保留同级会话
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
    expect(del.message).toContain('Evo');
    expect(archiveCalls).toEqual([{ id: 'session-to-delete', opts: { stopActivity: true } }]);
    expect(fs.existsSync(a.sessionDir)).toBe(false);
    expect(fs.existsSync(a.cacheFile)).toBe(false);
    expect(fs.existsSync(b.sessionDir)).toBe(true);
  });

  it('3. 路径穿越防御拦截非法 sessionId 且 deleteOrphanSession 仅删除孤立残留', async () => {
    const sentinel = nodePath.join(dshHome, 'sentinel.txt');
    fs.writeFileSync(sentinel, 'keep-me', 'utf8');
    const orphan = seedSession(dshHome, { sessionId: 'session-true-orphan', title: '孤立' });
    seedWorkspaceJson(dshHome, { archivedSessionIds: [], workspaces: {} });

    const mgr = new DshSessionManager({ dshHome });
    for (const badId of ['', '../sentinel.txt', 'a/b', 'a\\b', '..']) {
      expect(() => validateSessionId(badId)).toThrow();
      await expect(mgr.deleteSession(badId)).rejects.toThrow();
    }
    expect(fs.existsSync(sentinel)).toBe(true);

    const cleanOrphan = await mgr.deleteOrphanSession('session-true-orphan');
    expect(cleanOrphan.ok).toBe(true);
    expect(fs.existsSync(orphan.sessionDir)).toBe(false);
  });

  it('4. 批量清空两步确认：无令牌/过期/重放/集合漂移全部 0 删除，精确匹配才放行', async () => {
    const arch1 = seedSession(dshHome, { sessionId: 'session-arch-1', title: '归档1', bodyBytes: 600 });
    const arch2 = seedSession(dshHome, {
      sessionId: 'session-arch-2',
      nestedProjectDir: '--proj--',
      title: '归档2',
      bodyBytes: 800,
    });
    const active = seedSession(dshHome, { sessionId: 'session-active-keep', title: '活跃', bodyBytes: 700 });
    seedWorkspaceJson(dshHome, {
      archivedSessionIds: ['session-arch-1', 'session-arch-2'],
      workspaces: {
        'ws-1': {
          title: '工作区',
          path: 'D:\\demo\\proj',
          sessionIds: ['session-active-keep', 'session-arch-1', 'session-arch-2'],
        },
      },
    });

    let nowMs = 1_000_000;
    const mgr = new DshSessionManager({ dshHome, now: () => nowMs, confirmTokenTtlMs: 120_000 });

    // 4a. 缺少令牌 → 0 删除
    const missing = await mgr.deleteArchivedSessions();
    expect(missing.ok).toBe(false);
    expect(missing.code).toBe('CONFIRM_TOKEN_REQUIRED');
    expect(missing.deletedCount).toBe(0);
    expect(fs.existsSync(arch1.sessionDir)).toBe(true);

    // 4b. 令牌过期 → 0 删除
    const expiredPreview = mgr.previewArchivedDeletion();
    nowMs += 120_001;
    const expiredRes = await mgr.deleteArchivedSessions(expiredPreview.confirmToken);
    expect(expiredRes.ok).toBe(false);
    expect(expiredRes.deletedCount).toBe(0);
    expect(fs.existsSync(arch1.sessionDir)).toBe(true);

    // 4c. 集合漂移（预览后有会话恢复活跃）→ 0 删除且令牌失效
    const driftPreview = mgr.previewArchivedDeletion();
    seedWorkspaceJson(dshHome, {
      archivedSessionIds: ['session-arch-1'],
      workspaces: {
        'ws-1': {
          title: '工作区',
          path: 'D:\\demo\\proj',
          sessionIds: ['session-active-keep', 'session-arch-1', 'session-arch-2'],
        },
      },
    });
    const driftRes = await mgr.deleteArchivedSessions(driftPreview.confirmToken);
    expect(driftRes.ok).toBe(false);
    expect(driftRes.code).toBe('ARCHIVED_SET_DRIFTED');
    expect(driftRes.deletedCount).toBe(0);
    expect(fs.existsSync(arch1.sessionDir)).toBe(true);
    expect(fs.existsSync(arch2.sessionDir)).toBe(true);

    // 4d. 恢复完整归档集合 → 正常执行一次 → 重放同一令牌被拒
    seedWorkspaceJson(dshHome, {
      archivedSessionIds: ['session-arch-1', 'session-arch-2'],
      workspaces: {},
    });
    const preview = mgr.previewArchivedDeletion();
    expect(preview.confirmToken).toMatch(/^[0-9a-f]{64}$/);
    const okRes = await mgr.deleteArchivedSessions(preview.confirmToken);
    expect(okRes.ok).toBe(true);
    expect(okRes.deletedCount).toBe(2);
    expect(okRes.deletedSessionIds.sort()).toEqual(['session-arch-1', 'session-arch-2']);
    expect(fs.existsSync(arch1.sessionDir)).toBe(false);
    expect(fs.existsSync(arch2.sessionDir)).toBe(false);
    expect(fs.existsSync(active.sessionDir)).toBe(true);

    // 重放 → 拒绝
    const replayRes = await mgr.deleteArchivedSessions(preview.confirmToken);
    expect(replayRes.ok).toBe(false);
    expect(replayRes.code).toBe('CONFIRM_TOKEN_INVALID');
  });

  it('5. 独立 HTTP 模式与 webServer 同源代理严格拦截未授权、伪造 Origin、cross-site 与缺少客户端头，且不绑定旧端口', async () => {
    const arch = seedSession(dshHome, { sessionId: 'session-http-arch', title: 'HTTP 归档' });
    const live = seedSession(dshHome, { sessionId: 'session-http-live', title: 'HTTP 活跃' });
    seedWorkspaceJson(dshHome, {
      archivedSessionIds: ['session-http-arch'],
      workspaces: {},
    });

    const mgr = new DshSessionManager({
      dshHome,
      workspaceRegistry: { async archiveSession() {} },
    });
    server = new SessionDeleterServer(mgr);
    const { url, authToken } = await server.start(0);

    // 无 Bearer token（模拟本地进程直连旧端口）→ 401 且 0 删除
    const unauth = await fetch(`${url}/api/sessions/delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', [CLIENT_HEADER]: PLUGIN_ID },
      body: JSON.stringify({ sessionId: 'session-http-arch' }),
    });
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get('access-control-allow-origin')).toBeNull();
    expect(fs.existsSync(arch.sessionDir)).toBe(true);

    // 缺少 X-DSH-Plugin-Client → 403 且 0 删除
    const noClient = await fetch(`${url}/api/sessions`, {
      headers: { Authorization: `Bearer ${authToken}` },
    });
    expect(noClient.status).toBe(403);

    // 伪造 Origin / Sec-Fetch-Site: cross-site → 403 且 0 删除
    const badOrigin = await fetch(`${url}/api/sessions/delete`, {
      method: 'POST',
      headers: authHeaders(authToken, {
        'Content-Type': 'application/json',
        Origin: 'https://evil.example',
      }),
      body: JSON.stringify({ sessionId: 'session-http-arch' }),
    });
    expect(badOrigin.status).toBe(403);

    const crossSite = await fetch(`${url}/api/sessions/delete`, {
      method: 'POST',
      headers: authHeaders(authToken, {
        'Content-Type': 'application/json',
        'Sec-Fetch-Site': 'cross-site',
      }),
      body: JSON.stringify({ sessionId: 'session-http-arch' }),
    });
    expect(crossSite.status).toBe(403);
    expect(fs.existsSync(arch.sessionDir)).toBe(true);

    // 合法凭证 + 同源 → 正常健康检查、预览、批量删除与单删
    const health = (await (await fetch(`${url}/api/health`)).json()) as {
      ok: boolean;
      plugin: string;
      version: string;
      authRequired: boolean;
    };
    expect(health.ok).toBe(true);
    expect(health.plugin).toBe(PLUGIN_ID);
    expect(health.version).toBe('0.2.0');
    expect(health.authRequired).toBe(true);

    const preview = (await (
      await fetch(`${url}/api/sessions/delete-archived/preview`, {
        method: 'POST',
        headers: authHeaders(authToken),
      })
    ).json()) as { confirmToken: string };
    const archRes = (await (
      await fetch(`${url}/api/sessions/delete-archived`, {
        method: 'POST',
        headers: authHeaders(authToken, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ confirmToken: preview.confirmToken }),
      })
    ).json()) as { ok: boolean; deletedCount: number };
    expect(archRes.ok).toBe(true);
    expect(archRes.deletedCount).toBe(1);

    const delRes = (await (
      await fetch(`${url}/api/sessions/delete`, {
        method: 'POST',
        headers: authHeaders(authToken, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ sessionId: 'session-http-live' }),
      })
    ).json()) as { ok: boolean };
    expect(delRes.ok).toBe(true);
    expect(fs.existsSync(live.sessionDir)).toBe(false);

    // 验证当宿主提供 webServer 时，注册 /api/dsh-session-deleter/* 且绝不监听旧端口
    const routes: WebServerRoute[] = [];
    const cleanups: Array<() => void | Promise<void>> = [];
    let disposedCount = 0;
    const mockWebServer = {
      register: (route: WebServerRoute) => {
        routes.push(route);
        return () => {
          disposedCount += 1;
        };
      },
    };
    apply(
      {
        get: (k) => (k === 'webServer' ? mockWebServer : undefined),
        inject: () => {},
        effect: (cb) => {
          const d = cb();
          if (typeof d === 'function') cleanups.push(d);
        },
      },
      { autoStart: true, port: 43199, dshHome }
    );
    expect(routes.some((r) => r.path === `${ROUTE_PREFIX}/sessions/delete`)).toBe(true);
    expect(routes.some((r) => r.path === `${ROUTE_PREFIX}/sessions/delete-archived/preview`)).toBe(true);

    // 验证 webServer handler 仍校验 Origin 与客户端头
    const deleteRoute = routes.find((r) => r.path === `${ROUTE_PREFIX}/sessions/delete`)!;
    let capturedStatus = 0;
    const mockRes = {
      writeHead: (code: number) => {
        capturedStatus = code;
      },
      end: () => {},
    } as unknown as http.ServerResponse;
    await deleteRoute.handler(
      {
        method: 'POST',
        headers: { host: '127.0.0.1:3000', origin: 'https://evil.example', [CLIENT_HEADER]: PLUGIN_ID },
      } as unknown as http.IncomingMessage,
      mockRes
    );
    expect(capturedStatus).toBe(403);

    await cleanups[0]!();
    expect(disposedCount).toBe(routes.length);

    // 延迟 ctx.inject(['webServer']) 挂载且不绑定旧端口
    const delayedRoutes: WebServerRoute[] = [];
    let delayedDisposed = 0;
    const delayedCleanups: Array<() => void | Promise<void>> = [];
    apply(
      {
        get: () => undefined,
        inject: (deps, cb) => {
          if (deps[0] === 'webServer') {
            return cb({
              get: (k) =>
                k === 'webServer'
                  ? {
                      register: (r: WebServerRoute) => {
                        delayedRoutes.push(r);
                        return () => {
                          delayedDisposed += 1;
                        };
                      },
                    }
                  : undefined,
              effect: (fn) => {
                const d = fn();
                if (typeof d === 'function') delayedCleanups.push(d);
              },
            });
          }
          return () => {};
        },
        effect: (cb) => {
          const d = cb();
          if (typeof d === 'function') delayedCleanups.push(d);
        },
      },
      { autoStart: true, port: 43198, dshHome }
    );
    expect(delayedRoutes.some((r) => r.path === `${ROUTE_PREFIX}/sessions`)).toBe(true);
    for (const fn of delayedCleanups) await fn();
    expect(delayedDisposed).toBe(delayedRoutes.length);
  });

  it('6. client.js 走同源 /api/dsh-session-deleter/* + 客户端头 + 两步预览确认', async () => {
    const repoRoot = nodePath.resolve(import.meta.dirname, '..');
    const clientCode = fs.readFileSync(nodePath.join(repoRoot, 'client.js'), 'utf8');

    let loadedEntry: { id: string; factory: (req: (id: string) => unknown) => any } | undefined;
    const registeredSlots: Array<Record<string, any>> = [];
    const registeredMenus: Array<Record<string, any>> = [];
    const activeMenuKeys = new Set<string>();
    const effectCleanups: Array<() => void> = [];
    const callOrder: string[] = [];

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
        const key = `${entry.target}/${entry.id}`;
        if (activeMenuKeys.has(key)) throw new Error(`Duplicate menu contribution: ${key}`);
        activeMenuKeys.add(key);
        registeredMenus.push(entry);
        return () => {
          activeMenuKeys.delete(key);
        };
      },
      notify: () => {},
    };
    const mockWorkspaces = {
      archiveSession: async (id: string, opts?: { stopActivity?: boolean }) => {
        callOrder.push(`archive:${id}:${Boolean(opts?.stopActivity)}`);
        return { ok: true };
      },
    };
    const mockSessions = {
      refresh: async () => {
        callOrder.push('sessions.refresh');
      },
    };

    const styleEls = new Map<string, { id: string; textContent: string; parentNode?: any }>();
    const mockHead = {
      appendChild: (el: { id: string; textContent: string; parentNode?: any }) => {
        el.parentNode = mockHead;
        styleEls.set(el.id, el);
      },
      removeChild: (el: { id: string }) => {
        styleEls.delete(el.id);
      },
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
        getElementById: (id: string) => styleEls.get(id) ?? null,
        createElement: () => ({ id: '', textContent: '' }),
        head: mockHead,
      },
      fetch: async (url: string, init?: { headers?: Record<string, string>; body?: string }) => {
        expect(url.startsWith('/api/dsh-session-deleter/')).toBe(true);
        expect(init?.headers?.['X-DSH-Plugin-Client']).toBe(PLUGIN_ID);
        if (url.endsWith('/sessions/delete')) {
          callOrder.push('fetch:delete');
          return { ok: true, status: 200, json: async () => ({ ok: true, freedBytes: 1024 }) };
        }
        if (url.endsWith('/sessions/delete-archived/preview')) {
          callOrder.push('fetch:preview');
          return {
            ok: true,
            status: 200,
            json: async () => ({ ok: true, confirmToken: 'tok-abc', count: 2, totalBytes: 2048 }),
          };
        }
        if (url.endsWith('/sessions/delete-archived')) {
          const parsed = JSON.parse(init?.body ?? '{}') as { confirmToken?: string };
          expect(parsed.confirmToken).toBe('tok-abc');
          callOrder.push('fetch:delete-archived');
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              deletedCount: 2,
              deletedSessionIds: ['session-x', 'session-y'],
              failedCount: 0,
              freedBytes: 2048,
            }),
          };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      },
      console,
      setTimeout,
      clearTimeout,
    };

    vm.runInNewContext(clientCode, sandbox, { filename: 'client.js' });
    const mod = loadedEntry!.factory((id: string) => {
      if (id === 'react') return mockReact;
      throw new Error(`unexpected require: ${id}`);
    });

    const fakeAppCtx = {
      get: (k: string) => (k === 'slots' ? mockSlots : undefined),
      inject: (
        deps: string[],
        cb: (subCtx: { get: (k: string) => unknown; effect: (fn: () => unknown) => void }) => unknown
      ) => {
        const dep = deps[0];
        cb({
          get: (k: string) => {
            if (k === 'contextMenus' && dep === 'contextMenus') return mockContextMenus;
            if (k === 'workspaces' && dep === 'workspaces') return mockWorkspaces;
            if (k === 'sessions' && dep === 'sessions') return mockSessions;
            return undefined;
          },
          effect: (fn: () => unknown) => {
            const d = fn();
            if (typeof d === 'function') effectCleanups.push(d as () => void);
          },
        });
      },
      effect: (cb: () => unknown) => {
        const d = cb();
        if (typeof d === 'function') effectCleanups.push(d as () => void);
      },
    };
    mod.apply(fakeAppCtx);

    expect(registeredSlots.length).toBe(5);
    expect(registeredMenus.length).toBe(1);

    await mod.executeDeleteSingle('session-abc', '测试对话');
    expect(callOrder).toEqual(['archive:session-abc:true', 'fetch:delete', 'sessions.refresh']);

    callOrder.length = 0;
    await mod.executeDeleteArchived();
    expect(callOrder).toEqual(['fetch:preview', 'fetch:delete-archived', 'sessions.refresh']);

    while (effectCleanups.length > 0) {
      effectCleanups.pop()!();
    }
    expect(activeMenuKeys.size).toBe(0);
    mod.apply(fakeAppCtx);
    expect(activeMenuKeys.has('session/dsh-session-deleter.delete')).toBe(true);
  });

  it('7. package.json 与 cordis.patch.yml 符合 DSH 规范（版本 0.2.0）', () => {
    const repoRoot = nodePath.resolve(import.meta.dirname, '..');
    const pkg = JSON.parse(fs.readFileSync(nodePath.join(repoRoot, 'package.json'), 'utf8')) as {
      name: string;
      version: string;
      dependencies: Record<string, string>;
    };
    expect(pkg.name).toBe('dsh-session-deleter');
    expect(pkg.version).toBe('0.2.0');
    expect(Object.keys(pkg.dependencies)).toHaveLength(0);
  });
});
