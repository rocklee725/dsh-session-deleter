/**
 * DSH 会话扫描与安全永久删除管理器
 * - 零第三方运行时依赖，仅使用 Node 内置模块
 * - 严禁直接改写正在运行的 workspace.json；仅通过宿主可选 workspaceRegistry.archiveSession()
 *   确认停止任务并从侧边栏隐藏后，才允许删除 sessions 与 session_projcache 下对应物理文件
 * - 批量清空已归档会话采用「预览签发一次性确认令牌 + 执行时精确集合复核」两步机制
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as nodePath from 'node:path';
export const EVO_COPY_NOTE = '注意：仅删除 DSH 会话目录与缓存，Evo 轨迹库中的历史副本不会一并删除。';
export const CONFIRM_TOKEN_TTL_MS = 120_000;
const SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const RETRYABLE_FS_CODES = new Set(['EBUSY', 'EPERM', 'EMFILE', 'ENOTEMPTY']);
export function resolveDshHome(configured) {
    const fromArg = typeof configured === 'string' ? configured.trim() : '';
    const fromEnv = typeof process.env.DSH_HOME === 'string' ? process.env.DSH_HOME.trim() : '';
    const raw = fromArg || fromEnv || nodePath.join(os.homedir(), '.dsh');
    if (raw === '~')
        return os.homedir();
    if (raw.startsWith('~/') || raw.startsWith('~\\')) {
        return nodePath.resolve(os.homedir(), raw.slice(2));
    }
    return nodePath.resolve(raw);
}
export function validateSessionId(id) {
    const value = String(id ?? '').trim();
    if (!value ||
        value.includes('..') ||
        value.includes('/') ||
        value.includes('\\') ||
        !SESSION_ID_RE.test(value)) {
        throw new Error(`非法的会话 ID: ${value || '(空)'}`);
    }
    return value;
}
function assertContainedPath(allowedBase, targetPath) {
    const base = nodePath.resolve(allowedBase);
    const target = nodePath.resolve(targetPath);
    const rel = nodePath.relative(base, target);
    if (!rel || rel === '..' || rel.startsWith(`..${nodePath.sep}`) || nodePath.isAbsolute(rel)) {
        throw new Error(`拒绝删除越界路径: ${target}`);
    }
}
function safeStat(filePath) {
    try {
        return fs.lstatSync(filePath);
    }
    catch {
        return undefined;
    }
}
function measurePath(targetPath) {
    const rootStat = safeStat(targetPath);
    if (!rootStat)
        return { sizeBytes: 0, mtimeMs: 0 };
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
        return { sizeBytes: rootStat.size, mtimeMs: rootStat.mtimeMs };
    }
    let sizeBytes = 0;
    let mtimeMs = rootStat.mtimeMs;
    const stack = [targetPath];
    while (stack.length > 0) {
        const dir = stack.pop();
        let entries;
        try {
            entries = fs.readdirSync(dir, { withFileTypes: true });
        }
        catch {
            continue;
        }
        for (const entry of entries) {
            const full = nodePath.join(dir, entry.name);
            const st = safeStat(full);
            if (!st)
                continue;
            if (st.mtimeMs > mtimeMs)
                mtimeMs = st.mtimeMs;
            if (st.isDirectory() && !st.isSymbolicLink()) {
                stack.push(full);
            }
            else {
                sizeBytes += st.size;
            }
        }
    }
    return { sizeBytes, mtimeMs };
}
function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
async function rmWithRetry(targetPath, retries = 3, delayMs = 200) {
    let lastErr;
    for (let attempt = 0; attempt <= retries; attempt++) {
        try {
            await fs.promises.rm(targetPath, { recursive: true, force: true });
            return;
        }
        catch (err) {
            lastErr = err;
            const code = err?.code ?? '';
            if (attempt < retries && RETRYABLE_FS_CODES.has(code)) {
                await sleep(delayMs);
                continue;
            }
            throw err;
        }
    }
    throw lastErr;
}
function sameSortedIds(a, b) {
    if (a.length !== b.length)
        return false;
    for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i])
            return false;
    }
    return true;
}
function readWorkspaceMeta(dshHome) {
    const archivedSet = new Set();
    const pinnedSet = new Set();
    const sessionWorkspace = new Map();
    const wsPath = nodePath.join(dshHome, 'storages', 'workspace.json');
    if (!fs.existsSync(wsPath)) {
        return { hasWorkspaceFile: false, archivedSet, pinnedSet, sessionWorkspace };
    }
    try {
        const raw = JSON.parse(fs.readFileSync(wsPath, 'utf8'));
        if (Array.isArray(raw.global?.archivedSessionIds)) {
            for (const id of raw.global.archivedSessionIds) {
                if (typeof id === 'string' && id.trim())
                    archivedSet.add(id.trim());
            }
        }
        if (Array.isArray(raw.global?.pinnedSessionIds)) {
            for (const id of raw.global.pinnedSessionIds) {
                if (typeof id === 'string' && id.trim())
                    pinnedSet.add(id.trim());
            }
        }
        const workspaces = raw.tables?.workspaces;
        if (workspaces && typeof workspaces === 'object') {
            for (const rec of Object.values(workspaces)) {
                if (!rec || typeof rec !== 'object')
                    continue;
                const wsPathStr = typeof rec.path === 'string' ? rec.path.trim() : '';
                const title = typeof rec.title === 'string' && rec.title.trim()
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
    }
    catch {
        // workspace.json 读取异常时保持只读容错，不阻断列表展示
    }
    return { hasWorkspaceFile: true, archivedSet, pinnedSet, sessionWorkspace };
}
function readProjCacheMeta(cacheFile) {
    if (!fs.existsSync(cacheFile))
        return {};
    try {
        const raw = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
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
        const lastPromptAt = typeof rows?.sessionListMetadata?.val?.lastPromptAt === 'number' &&
            Number.isFinite(rows.sessionListMetadata.val.lastPromptAt)
            ? rows.sessionListMetadata.val.lastPromptAt
            : undefined;
        return { title, createdAt, lastPromptAt, cwd };
    }
    catch {
        return {};
    }
}
export class DshSessionManager {
    dshHome;
    sessionsDir;
    projCacheDir;
    workspaceRegistry;
    now;
    tokenTtlMs;
    pendingTokens = new Map();
    constructor(opts = {}) {
        this.dshHome = resolveDshHome(opts.dshHome);
        this.sessionsDir = nodePath.join(this.dshHome, 'sessions');
        this.projCacheDir = nodePath.join(this.dshHome, 'storages', 'session_projcache', 'sessions');
        this.workspaceRegistry = opts.workspaceRegistry;
        this.now = opts.now ?? (() => Date.now());
        this.tokenTtlMs = opts.confirmTokenTtlMs ?? CONFIRM_TOKEN_TTL_MS;
    }
    setWorkspaceRegistry(reg) {
        this.workspaceRegistry = reg;
    }
    pruneExpiredTokens() {
        const current = this.now();
        for (const [token, entry] of this.pendingTokens.entries()) {
            if (current > entry.expiresAt) {
                this.pendingTokens.delete(token);
            }
        }
    }
    collectSessionPaths() {
        const found = new Map();
        const addPath = (sessionId, fullPath) => {
            if (!SESSION_ID_RE.test(sessionId) || sessionId.includes('..'))
                return;
            let set = found.get(sessionId);
            if (!set) {
                set = new Set();
                found.set(sessionId, set);
            }
            set.add(nodePath.resolve(fullPath));
        };
        if (!fs.existsSync(this.sessionsDir)) {
            return new Map();
        }
        let topEntries;
        try {
            topEntries = fs.readdirSync(this.sessionsDir, { withFileTypes: true });
        }
        catch {
            return new Map();
        }
        for (const entry of topEntries) {
            if (!entry.isDirectory())
                continue;
            const topPath = nodePath.join(this.sessionsDir, entry.name);
            if (entry.name.startsWith('session-')) {
                addPath(entry.name, topPath);
                continue;
            }
            // 二级项目目录：<dshHome>/sessions/<projectDir>/<session-*>
            let subEntries;
            try {
                subEntries = fs.readdirSync(topPath, { withFileTypes: true });
            }
            catch {
                continue;
            }
            for (const sub of subEntries) {
                if (!sub.isDirectory() || !sub.name.startsWith('session-'))
                    continue;
                addPath(sub.name, nodePath.join(topPath, sub.name));
            }
        }
        const result = new Map();
        for (const [id, set] of found.entries()) {
            result.set(id, Array.from(set));
        }
        return result;
    }
    async removeSessionFiles(sessionId) {
        const candidates = [];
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
        const deletedPaths = [];
        let freedBytes = 0;
        for (const item of candidates) {
            assertContainedPath(item.base, item.target);
            const measured = measurePath(item.target);
            await rmWithRetry(item.target);
            deletedPaths.push(item.target);
            freedBytes += measured.sizeBytes;
        }
        return { deletedPaths, freedBytes };
    }
    listSessions() {
        const wsMeta = readWorkspaceMeta(this.dshHome);
        const sessionPathsMap = this.collectSessionPaths();
        const allIds = new Set(sessionPathsMap.keys());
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
            }
            catch {
                // 忽略缓存目录读取异常
            }
        }
        const sessions = [];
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
                if (m.mtimeMs > maxMtime)
                    maxMtime = m.mtimeMs;
            }
            if (hasProjCache) {
                const m = measurePath(cacheFile);
                sizeBytes += m.sizeBytes;
                if (m.mtimeMs > maxMtime)
                    maxMtime = m.mtimeMs;
            }
            const wsInfo = wsMeta.sessionWorkspace.get(sessionId);
            const archived = wsMeta.archivedSet.has(sessionId);
            const orphan = wsMeta.hasWorkspaceFile && !wsInfo && !archived;
            const workspacePath = wsInfo?.path ?? cacheMeta.cwd;
            const workspaceTitle = wsInfo?.title ??
                (workspacePath ? nodePath.basename(workspacePath) : '未分组');
            const updatedAt = cacheMeta.lastPromptAt ?? (maxMtime || cacheMeta.createdAt || 0);
            sessions.push({
                sessionId,
                title: cacheMeta.title ?? sessionId,
                workspaceTitle,
                ...(workspacePath ? { workspacePath } : {}),
                archived,
                pinned: wsMeta.pinnedSet.has(sessionId),
                orphan,
                sizeBytes,
                ...(typeof cacheMeta.createdAt === 'number' ? { createdAt: cacheMeta.createdAt } : {}),
                updatedAt,
                locationCount: paths.length,
                hasProjCache,
            });
        }
        sessions.sort((a, b) => b.updatedAt - a.updatedAt || a.sessionId.localeCompare(b.sessionId));
        let archivedCount = 0;
        let orphanCount = 0;
        let totalSizeBytes = 0;
        let archivedSizeBytes = 0;
        for (const s of sessions) {
            totalSizeBytes += s.sizeBytes;
            if (s.archived) {
                archivedCount += 1;
                archivedSizeBytes += s.sizeBytes;
            }
            if (s.orphan) {
                orphanCount += 1;
            }
        }
        return {
            sessions,
            summary: {
                totalCount: sessions.length,
                archivedCount,
                activeCount: sessions.length - archivedCount,
                orphanCount,
                totalSizeBytes,
                archivedSizeBytes,
            },
            evoNote: EVO_COPY_NOTE,
        };
    }
    async deleteSession(rawSessionId, opts = {}) {
        const sessionId = validateSessionId(rawSessionId);
        const wsMeta = readWorkspaceMeta(this.dshHome);
        const isArchived = wsMeta.archivedSet.has(sessionId);
        let archivedViaHost = false;
        if (!isArchived) {
            if (opts.skipHostArchive) {
                return {
                    ok: false,
                    sessionId,
                    deletedPaths: [],
                    freedBytes: 0,
                    archivedViaHost: false,
                    code: 'NOT_ARCHIVED',
                    message: `拒绝跳过归档删除未归档会话 ${sessionId}（未删除任何文件）`,
                    evoNote: EVO_COPY_NOTE,
                };
            }
            if (!this.workspaceRegistry || typeof this.workspaceRegistry.archiveSession !== 'function') {
                return {
                    ok: false,
                    sessionId,
                    deletedPaths: [],
                    freedBytes: 0,
                    archivedViaHost: false,
                    code: 'ARCHIVE_UNAVAILABLE',
                    message: `宿主归档服务未就绪，无法确认停止活跃会话 ${sessionId}，已中止删除（0 文件被删除）`,
                    evoNote: EVO_COPY_NOTE,
                };
            }
            try {
                await this.workspaceRegistry.archiveSession(sessionId, { stopActivity: true });
                archivedViaHost = true;
            }
            catch (err) {
                return {
                    ok: false,
                    sessionId,
                    deletedPaths: [],
                    freedBytes: 0,
                    archivedViaHost: false,
                    code: 'ARCHIVE_FAILED',
                    message: `停止并归档会话 ${sessionId} 失败，已中止删除（0 文件被删除）：${err instanceof Error ? err.message : String(err)}`,
                    evoNote: EVO_COPY_NOTE,
                };
            }
        }
        const { deletedPaths, freedBytes } = await this.removeSessionFiles(sessionId);
        const message = deletedPaths.length > 0
            ? `已彻底删除会话 ${sessionId}（释放 ${freedBytes} 字节）。${EVO_COPY_NOTE}`
            : archivedViaHost
                ? `已从侧边栏移除会话 ${sessionId}（未发现本地残留文件）。${EVO_COPY_NOTE}`
                : `未找到会话 ${sessionId} 的本地文件`;
        return {
            ok: true,
            sessionId,
            deletedPaths,
            freedBytes,
            archivedViaHost,
            message,
            evoNote: EVO_COPY_NOTE,
        };
    }
    /**
     * 仅允许删除未归属任何活跃工作区的孤立残留会话或已归档会话；
     * 任何仍在工作区且未归档的会话都会被硬拒绝（0 文件被删除）。
     */
    async deleteOrphanSession(rawSessionId) {
        const sessionId = validateSessionId(rawSessionId);
        const wsMeta = readWorkspaceMeta(this.dshHome);
        if (!wsMeta.hasWorkspaceFile) {
            return {
                ok: false,
                sessionId,
                deletedPaths: [],
                freedBytes: 0,
                archivedViaHost: false,
                code: 'WORKSPACE_META_MISSING',
                message: `未找到 workspace.json，无法确认会话 ${sessionId} 是否为孤立残留，已中止删除（0 文件被删除）`,
                evoNote: EVO_COPY_NOTE,
            };
        }
        const isArchived = wsMeta.archivedSet.has(sessionId);
        const inWorkspace = wsMeta.sessionWorkspace.has(sessionId);
        if (!isArchived && inWorkspace) {
            return {
                ok: false,
                sessionId,
                deletedPaths: [],
                freedBytes: 0,
                archivedViaHost: false,
                code: 'ACTIVE_SESSION_REFUSED',
                message: `拒绝按孤立残留删除活跃会话 ${sessionId}，请先停止并归档（0 文件被删除）`,
                evoNote: EVO_COPY_NOTE,
            };
        }
        if (!isArchived && !inWorkspace) {
            const { deletedPaths, freedBytes } = await this.removeSessionFiles(sessionId);
            return {
                ok: true,
                sessionId,
                deletedPaths,
                freedBytes,
                archivedViaHost: false,
                message: deletedPaths.length > 0
                    ? `已清理孤立残留会话 ${sessionId}（释放 ${freedBytes} 字节）。${EVO_COPY_NOTE}`
                    : `未找到孤立会话 ${sessionId} 的本地文件`,
                evoNote: EVO_COPY_NOTE,
            };
        }
        return this.deleteSession(sessionId, { skipHostArchive: true });
    }
    /**
     * 批量清空第一步：扫描当前已归档会话并签发绑定精确集合的一次性确认令牌（默认 120s 有效）。
     */
    previewArchivedDeletion() {
        this.pruneExpiredTokens();
        const { sessions } = this.listSessions();
        const targets = sessions
            .filter((s) => s.archived)
            .sort((a, b) => a.sessionId.localeCompare(b.sessionId));
        const sessionIds = targets.map((s) => s.sessionId);
        const totalBytes = targets.reduce((acc, s) => acc + s.sizeBytes, 0);
        const confirmToken = crypto.randomBytes(32).toString('hex');
        const expiresAt = this.now() + this.tokenTtlMs;
        this.pendingTokens.set(confirmToken, {
            sessionIds,
            totalBytes,
            expiresAt,
        });
        return {
            ok: true,
            confirmToken,
            expiresAt,
            ttlMs: this.tokenTtlMs,
            count: sessionIds.length,
            sessionIds,
            totalBytes,
            evoNote: EVO_COPY_NOTE,
        };
    }
    /**
     * 批量清空第二步：校验并立即销毁一次性令牌，复核当前已归档会话集合完全一致后才执行删除。
     */
    async deleteArchivedSessions(confirmToken) {
        this.pruneExpiredTokens();
        const token = typeof confirmToken === 'string' ? confirmToken.trim() : '';
        if (!token) {
            return {
                ok: false,
                code: 'CONFIRM_TOKEN_REQUIRED',
                deletedCount: 0,
                deletedSessionIds: [],
                failedCount: 0,
                freedBytes: 0,
                failed: [],
                message: '缺少批量删除确认令牌，请先调用预览接口获取 confirmToken（0 文件被删除）',
                evoNote: EVO_COPY_NOTE,
            };
        }
        const pending = this.pendingTokens.get(token);
        if (!pending) {
            return {
                ok: false,
                code: 'CONFIRM_TOKEN_INVALID',
                deletedCount: 0,
                deletedSessionIds: [],
                failedCount: 0,
                freedBytes: 0,
                failed: [],
                message: '确认令牌无效、已过期或已被使用，请重新预览（0 文件被删除）',
                evoNote: EVO_COPY_NOTE,
            };
        }
        // 一次性消费：无论后续校验是否通过，立刻作废，杜绝重放
        this.pendingTokens.delete(token);
        if (this.now() > pending.expiresAt) {
            return {
                ok: false,
                code: 'CONFIRM_TOKEN_EXPIRED',
                deletedCount: 0,
                deletedSessionIds: [],
                failedCount: 0,
                freedBytes: 0,
                failed: [],
                message: '确认令牌已过期，请重新预览（0 文件被删除）',
                evoNote: EVO_COPY_NOTE,
            };
        }
        const { sessions } = this.listSessions();
        const currentArchivedIds = sessions
            .filter((s) => s.archived)
            .map((s) => s.sessionId)
            .sort((a, b) => a.localeCompare(b));
        if (!sameSortedIds(pending.sessionIds, currentArchivedIds)) {
            return {
                ok: false,
                code: 'ARCHIVED_SET_DRIFTED',
                deletedCount: 0,
                deletedSessionIds: [],
                failedCount: 0,
                freedBytes: 0,
                failed: [],
                message: '已归档会话集合在预览后发生变化（可能有会话被恢复或新增），已中止删除（0 文件被删除）',
                evoNote: EVO_COPY_NOTE,
            };
        }
        let deletedCount = 0;
        const deletedSessionIds = [];
        let freedBytes = 0;
        const failed = [];
        for (const sessionId of currentArchivedIds) {
            try {
                const res = await this.deleteSession(sessionId, { skipHostArchive: true });
                if (!res.ok) {
                    failed.push({ sessionId, message: res.message });
                    continue;
                }
                deletedCount += 1;
                deletedSessionIds.push(sessionId);
                freedBytes += res.freedBytes;
            }
            catch (err) {
                failed.push({
                    sessionId,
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
            evoNote: EVO_COPY_NOTE,
        };
    }
}
//# sourceMappingURL=session-manager.js.map