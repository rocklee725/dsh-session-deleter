/**
 * DSH 会话扫描与安全永久删除管理器
 * - 零第三方运行时依赖，仅使用 Node 内置模块
 * - 严禁直接改写正在运行的 workspace.json；仅通过宿主可选 workspaceRegistry.archiveSession()
 *   停止任务并从侧边栏隐藏，随后安全删除 sessions 与 session_projcache 下对应物理文件
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as nodePath from 'node:path';

export interface WorkspaceRegistryLike {
  archiveSession(
    sessionId: string,
    options?: { stopActivity?: boolean }
  ): Promise<void> | void;
}

export interface SessionRecordItem {
  sessionId: string;
  title: string;
  workspaceTitle: string;
  workspacePath?: string;
  archived: boolean;
  pinned: boolean;
  sizeBytes: number;
  createdAt?: number;
  updatedAt: number;
  locationCount: number;
  hasProjCache: boolean;
}

export interface SessionListSummary {
  totalCount: number;
  archivedCount: number;
  activeCount: number;
  totalSizeBytes: number;
  archivedSizeBytes: number;
}

export interface SessionListResult {
  sessions: SessionRecordItem[];
  summary: SessionListSummary;
}

export interface DeleteSessionResult {
  ok: boolean;
  sessionId: string;
  deletedPaths: string[];
  freedBytes: number;
  archivedViaHost: boolean;
  message: string;
}

export interface DeleteArchivedResult {
  ok: boolean;
  deletedCount: number;
  deletedSessionIds: string[];
  failedCount: number;
  freedBytes: number;
  failed: Array<{ sessionId: string; message: string }>;
}

const SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const RETRYABLE_FS_CODES = new Set(['EBUSY', 'EPERM', 'EMFILE', 'ENOTEMPTY']);

export function resolveDshHome(configured?: string): string {
  const fromArg = typeof configured === 'string' ? configured.trim() : '';
  const fromEnv = typeof process.env.DSH_HOME === 'string' ? process.env.DSH_HOME.trim() : '';
  const raw = fromArg || fromEnv || nodePath.join(os.homedir(), '.dsh');
  if (raw === '~') return os.homedir();
  if (raw.startsWith('~/') || raw.startsWith('~\\')) {
    return nodePath.resolve(os.homedir(), raw.slice(2));
  }
  return nodePath.resolve(raw);
}

export function validateSessionId(id: string): string {
  const value = String(id ?? '').trim();
  if (
    !value ||
    value.includes('..') ||
    value.includes('/') ||
    value.includes('\\') ||
    !SESSION_ID_RE.test(value)
  ) {
    throw new Error(`非法的会话 ID: ${value || '(空)'}`);
  }
  return value;
}

function assertContainedPath(allowedBase: string, targetPath: string): void {
  const base = nodePath.resolve(allowedBase);
  const target = nodePath.resolve(targetPath);
  const rel = nodePath.relative(base, target);
  if (!rel || rel === '..' || rel.startsWith(`..${nodePath.sep}`) || nodePath.isAbsolute(rel)) {
    throw new Error(`拒绝删除越界路径: ${target}`);
  }
}

function safeStat(filePath: string): fs.Stats | undefined {
  try {
    return fs.lstatSync(filePath);
  } catch {
    return undefined;
  }
}

function measurePath(targetPath: string): { sizeBytes: number; mtimeMs: number } {
  const rootStat = safeStat(targetPath);
  if (!rootStat) return { sizeBytes: 0, mtimeMs: 0 };
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    return { sizeBytes: rootStat.size, mtimeMs: rootStat.mtimeMs };
  }

  let sizeBytes = 0;
  let mtimeMs = rootStat.mtimeMs;
  const stack: string[] = [targetPath];

  while (stack.length > 0) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = nodePath.join(dir, entry.name);
      const st = safeStat(full);
      if (!st) continue;
      if (st.mtimeMs > mtimeMs) mtimeMs = st.mtimeMs;
      if (st.isDirectory() && !st.isSymbolicLink()) {
        stack.push(full);
      } else {
        sizeBytes += st.size;
      }
    }
  }
  return { sizeBytes, mtimeMs };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function rmWithRetry(targetPath: string, retries = 3, delayMs = 200): Promise<void> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      await fs.promises.rm(targetPath, { recursive: true, force: true });
      return;
    } catch (err) {
      lastErr = err;
      const code = (err as NodeJS.ErrnoException | undefined)?.code ?? '';
      if (attempt < retries && RETRYABLE_FS_CODES.has(code)) {
        await sleep(delayMs);
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

interface WorkspaceMeta {
  archivedSet: Set<string>;
  pinnedSet: Set<string>;
  sessionWorkspace: Map<string, { title: string; path?: string }>;
}

interface ProjCacheMeta {
  title?: string;
  createdAt?: number;
  lastPromptAt?: number;
  cwd?: string;
}

function readWorkspaceMeta(dshHome: string): WorkspaceMeta {
  const archivedSet = new Set<string>();
  const pinnedSet = new Set<string>();
  const sessionWorkspace = new Map<string, { title: string; path?: string }>();

  const wsPath = nodePath.join(dshHome, 'storages', 'workspace.json');
  if (!fs.existsSync(wsPath)) {
    return { archivedSet, pinnedSet, sessionWorkspace };
  }

  try {
    const raw = JSON.parse(fs.readFileSync(wsPath, 'utf8')) as {
      global?: { archivedSessionIds?: unknown; pinnedSessionIds?: unknown };
      tables?: { workspaces?: Record<string, { title?: unknown; path?: unknown; sessionIds?: unknown }> };
    };

    if (Array.isArray(raw.global?.archivedSessionIds)) {
      for (const id of raw.global.archivedSessionIds) {
        if (typeof id === 'string' && id.trim()) archivedSet.add(id.trim());
      }
    }
    if (Array.isArray(raw.global?.pinnedSessionIds)) {
      for (const id of raw.global.pinnedSessionIds) {
        if (typeof id === 'string' && id.trim()) pinnedSet.add(id.trim());
      }
    }

    const workspaces = raw.tables?.workspaces;
    if (workspaces && typeof workspaces === 'object') {
      for (const rec of Object.values(workspaces)) {
        if (!rec || typeof rec !== 'object') continue;
        const wsPathStr = typeof rec.path === 'string' ? rec.path.trim() : '';
        const title =
          typeof rec.title === 'string' && rec.title.trim()
            ? rec.title.trim()
            : wsPathStr
              ? nodePath.basename(wsPathStr)
              : '未命名工作区';
        if (Array.isArray(rec.sessionIds)) {
          for (const sid of rec.sessionIds) {
            if (typeof sid === 'string' && sid.trim()) {
              sessionWorkspace.set(sid.trim(), {
                title,
                ...(wsPathStr ? { path: wsPathStr } : {}),
              });
            }
          }
        }
      }
    }
  } catch {
    // workspace.json 读取异常时保持只读容错，不阻断列表展示
  }

  return { archivedSet, pinnedSet, sessionWorkspace };
}

function readProjCacheMeta(cacheFile: string): ProjCacheMeta {
  if (!fs.existsSync(cacheFile)) return {};
  try {
    const raw = JSON.parse(fs.readFileSync(cacheFile, 'utf8')) as {
      record?: {
        identity?: { createdAt?: unknown; cwd?: unknown };
        rows?: {
          title?: { val?: unknown };
          sessionListMetadata?: { val?: { lastPromptAt?: unknown } };
        };
      };
    };
    const identity = raw.record?.identity;
    const rows = raw.record?.rows;
    const title = typeof rows?.title?.val === 'string' && rows.title.val.trim()
      ? rows.title.val.trim()
      : undefined;
    const createdAt = typeof identity?.createdAt === 'number' && Number.isFinite(identity.createdAt)
      ? identity.createdAt
      : undefined;
    const cwd = typeof identity?.cwd === 'string' && identity.cwd.trim()
      ? identity.cwd.trim()
      : undefined;
    const lastPromptAt =
      typeof rows?.sessionListMetadata?.val?.lastPromptAt === 'number' &&
      Number.isFinite(rows.sessionListMetadata.val.lastPromptAt)
        ? rows.sessionListMetadata.val.lastPromptAt
        : undefined;
    return { title, createdAt, lastPromptAt, cwd };
  } catch {
    return {};
  }
}

export class DshSessionManager {
  readonly dshHome: string;
  private readonly sessionsDir: string;
  private readonly projCacheDir: string;
  private workspaceRegistry?: WorkspaceRegistryLike;

  constructor(
    opts: {
      dshHome?: string;
      workspaceRegistry?: WorkspaceRegistryLike;
    } = {}
  ) {
    this.dshHome = resolveDshHome(opts.dshHome);
    this.sessionsDir = nodePath.join(this.dshHome, 'sessions');
    this.projCacheDir = nodePath.join(this.dshHome, 'storages', 'session_projcache', 'sessions');
    this.workspaceRegistry = opts.workspaceRegistry;
  }

  setWorkspaceRegistry(reg?: WorkspaceRegistryLike): void {
    this.workspaceRegistry = reg;
  }

  private collectSessionPaths(): Map<string, string[]> {
    const found = new Map<string, Set<string>>();
    const addPath = (sessionId: string, fullPath: string) => {
      if (!SESSION_ID_RE.test(sessionId) || sessionId.includes('..')) return;
      let set = found.get(sessionId);
      if (!set) {
        set = new Set<string>();
        found.set(sessionId, set);
      }
      set.add(nodePath.resolve(fullPath));
    };

    if (!fs.existsSync(this.sessionsDir)) {
      return new Map();
    }

    let topEntries: fs.Dirent[];
    try {
      topEntries = fs.readdirSync(this.sessionsDir, { withFileTypes: true });
    } catch {
      return new Map();
    }

    for (const entry of topEntries) {
      if (!entry.isDirectory()) continue;
      const topPath = nodePath.join(this.sessionsDir, entry.name);
      if (entry.name.startsWith('session-')) {
        addPath(entry.name, topPath);
        continue;
      }

      // 二级项目目录：<dshHome>/sessions/<projectDir>/<session-*>
      let subEntries: fs.Dirent[];
      try {
        subEntries = fs.readdirSync(topPath, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const sub of subEntries) {
        if (!sub.isDirectory() || !sub.name.startsWith('session-')) continue;
        addPath(sub.name, nodePath.join(topPath, sub.name));
      }
    }

    const result = new Map<string, string[]>();
    for (const [id, set] of found.entries()) {
      result.set(id, Array.from(set));
    }
    return result;
  }

  listSessions(): SessionListResult {
    const wsMeta = readWorkspaceMeta(this.dshHome);
    const sessionPathsMap = this.collectSessionPaths();

    const allIds = new Set<string>(sessionPathsMap.keys());
    if (fs.existsSync(this.projCacheDir)) {
      try {
        for (const name of fs.readdirSync(this.projCacheDir)) {
          if (name.startsWith('session-') && name.endsWith('.json')) {
            const id = name.slice(0, -'.json'.length);
            if (SESSION_ID_RE.test(id) && !id.includes('..')) {
              allIds.add(id);
            }
          }
        }
      } catch {
        // 忽略缓存目录读取异常
      }
    }

    const sessions: SessionRecordItem[] = [];
    for (const sessionId of allIds) {
      const paths = sessionPathsMap.get(sessionId) ?? [];
      const cacheFile = nodePath.join(this.projCacheDir, `${sessionId}.json`);
      const hasProjCache = fs.existsSync(cacheFile);
      const cacheMeta = hasProjCache ? readProjCacheMeta(cacheFile) : {};

      let sizeBytes = 0;
      let maxMtime = 0;
      for (const p of paths) {
        const m = measurePath(p);
        sizeBytes += m.sizeBytes;
        if (m.mtimeMs > maxMtime) maxMtime = m.mtimeMs;
      }
      if (hasProjCache) {
        const m = measurePath(cacheFile);
        sizeBytes += m.sizeBytes;
        if (m.mtimeMs > maxMtime) maxMtime = m.mtimeMs;
      }

      const wsInfo = wsMeta.sessionWorkspace.get(sessionId);
      const workspacePath = wsInfo?.path ?? cacheMeta.cwd;
      const workspaceTitle =
        wsInfo?.title ??
        (workspacePath ? nodePath.basename(workspacePath) : '未分组');
      const updatedAt = cacheMeta.lastPromptAt ?? (maxMtime || cacheMeta.createdAt || 0);

      sessions.push({
        sessionId,
        title: cacheMeta.title ?? sessionId,
        workspaceTitle,
        ...(workspacePath ? { workspacePath } : {}),
        archived: wsMeta.archivedSet.has(sessionId),
        pinned: wsMeta.pinnedSet.has(sessionId),
        sizeBytes,
        ...(typeof cacheMeta.createdAt === 'number' ? { createdAt: cacheMeta.createdAt } : {}),
        updatedAt,
        locationCount: paths.length,
        hasProjCache,
      });
    }

    sessions.sort((a, b) => b.updatedAt - a.updatedAt || a.sessionId.localeCompare(b.sessionId));

    let archivedCount = 0;
    let totalSizeBytes = 0;
    let archivedSizeBytes = 0;
    for (const s of sessions) {
      totalSizeBytes += s.sizeBytes;
      if (s.archived) {
        archivedCount += 1;
        archivedSizeBytes += s.sizeBytes;
      }
    }

    return {
      sessions,
      summary: {
        totalCount: sessions.length,
        archivedCount,
        activeCount: sessions.length - archivedCount,
        totalSizeBytes,
        archivedSizeBytes,
      },
    };
  }

  async deleteSession(
    rawSessionId: string,
    opts: { skipHostArchive?: boolean } = {}
  ): Promise<DeleteSessionResult> {
    const sessionId = validateSessionId(rawSessionId);
    const wsMeta = readWorkspaceMeta(this.dshHome);

    let archivedViaHost = false;
    if (
      !opts.skipHostArchive &&
      this.workspaceRegistry &&
      typeof this.workspaceRegistry.archiveSession === 'function' &&
      !wsMeta.archivedSet.has(sessionId)
    ) {
      try {
        await this.workspaceRegistry.archiveSession(sessionId, { stopActivity: true });
        archivedViaHost = true;
      } catch {
        // 宿主归档失败（如已不存在或未启动）不阻断本地文件清理
      }
    }

    const candidates: Array<{ base: string; target: string }> = [];
    const foundPaths = this.collectSessionPaths().get(sessionId) ?? [];
    for (const p of foundPaths) {
      assertContainedPath(this.sessionsDir, p);
      candidates.push({ base: this.sessionsDir, target: p });
    }

    const cacheFile = nodePath.resolve(this.projCacheDir, `${sessionId}.json`);
    if (fs.existsSync(cacheFile)) {
      assertContainedPath(this.projCacheDir, cacheFile);
      candidates.push({ base: this.projCacheDir, target: cacheFile });
    }

    const deletedPaths: string[] = [];
    let freedBytes = 0;
    for (const item of candidates) {
      assertContainedPath(item.base, item.target);
      const measured = measurePath(item.target);
      await rmWithRetry(item.target);
      deletedPaths.push(item.target);
      freedBytes += measured.sizeBytes;
    }

    const message =
      deletedPaths.length > 0
        ? `已彻底删除会话 ${sessionId}（释放 ${freedBytes} 字节）`
        : archivedViaHost
          ? `已从侧边栏移除会话 ${sessionId}（未发现本地残留文件）`
          : `未找到会话 ${sessionId} 的本地文件`;

    return {
      ok: true,
      sessionId,
      deletedPaths,
      freedBytes,
      archivedViaHost,
      message,
    };
  }

  async deleteArchivedSessions(): Promise<DeleteArchivedResult> {
    const { sessions } = this.listSessions();
    const targets = sessions.filter((s) => s.archived);

    let deletedCount = 0;
    const deletedSessionIds: string[] = [];
    let freedBytes = 0;
    const failed: Array<{ sessionId: string; message: string }> = [];

    for (const item of targets) {
      try {
        const res = await this.deleteSession(item.sessionId, { skipHostArchive: true });
        deletedCount += 1;
        deletedSessionIds.push(item.sessionId);
        freedBytes += res.freedBytes;
      } catch (err) {
        failed.push({
          sessionId: item.sessionId,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return {
      ok: failed.length === 0,
      deletedCount,
      deletedSessionIds,
      failedCount: failed.length,
      freedBytes,
      failed,
    };
  }
}
