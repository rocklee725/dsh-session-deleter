/**
 * DSH 会话扫描与安全永久删除管理器
 * - 零第三方运行时依赖，仅使用 Node 内置模块
 * - 严禁直接改写正在运行的 workspace.json；仅通过宿主可选 workspaceRegistry.archiveSession()
 *   确认停止任务并从侧边栏隐藏后，才允许删除 sessions 与 session_projcache 下对应物理文件
 * - 批量清空已归档会话采用「预览签发一次性确认令牌 + 执行时精确集合复核」两步机制
 */
export declare const EVO_COPY_NOTE = "\u6CE8\u610F\uFF1A\u4EC5\u5220\u9664 DSH \u4F1A\u8BDD\u76EE\u5F55\u4E0E\u7F13\u5B58\uFF0CEvo \u8F68\u8FF9\u5E93\u4E2D\u7684\u5386\u53F2\u526F\u672C\u4E0D\u4F1A\u4E00\u5E76\u5220\u9664\u3002";
export declare const CONFIRM_TOKEN_TTL_MS = 120000;
export interface WorkspaceRegistryLike {
    archiveSession(sessionId: string, options?: {
        stopActivity?: boolean;
    }): Promise<void> | void;
}
export interface SessionRecordItem {
    sessionId: string;
    title: string;
    workspaceTitle: string;
    workspacePath?: string;
    archived: boolean;
    pinned: boolean;
    orphan: boolean;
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
    orphanCount: number;
    totalSizeBytes: number;
    archivedSizeBytes: number;
}
export interface SessionListResult {
    sessions: SessionRecordItem[];
    summary: SessionListSummary;
    evoNote: string;
}
export interface DeleteSessionResult {
    ok: boolean;
    sessionId: string;
    deletedPaths: string[];
    freedBytes: number;
    archivedViaHost: boolean;
    code?: string;
    message: string;
    evoNote: string;
}
export interface ArchivedDeletionPreview {
    ok: true;
    confirmToken: string;
    expiresAt: number;
    ttlMs: number;
    count: number;
    sessionIds: string[];
    totalBytes: number;
    evoNote: string;
}
export interface DeleteArchivedResult {
    ok: boolean;
    code?: string;
    deletedCount: number;
    deletedSessionIds: string[];
    failedCount: number;
    freedBytes: number;
    failed: Array<{
        sessionId: string;
        message: string;
    }>;
    message?: string;
    evoNote: string;
}
export declare function resolveDshHome(configured?: string): string;
export declare function validateSessionId(id: string): string;
export declare class DshSessionManager {
    readonly dshHome: string;
    private readonly sessionsDir;
    private readonly projCacheDir;
    private workspaceRegistry?;
    private readonly now;
    private readonly tokenTtlMs;
    private readonly pendingTokens;
    constructor(opts?: {
        dshHome?: string;
        workspaceRegistry?: WorkspaceRegistryLike;
        now?: () => number;
        confirmTokenTtlMs?: number;
    });
    setWorkspaceRegistry(reg?: WorkspaceRegistryLike): void;
    private pruneExpiredTokens;
    private collectSessionPaths;
    private removeSessionFiles;
    listSessions(): SessionListResult;
    deleteSession(rawSessionId: string, opts?: {
        skipHostArchive?: boolean;
    }): Promise<DeleteSessionResult>;
    /**
     * 仅允许删除未归属任何活跃工作区的孤立残留会话或已归档会话；
     * 任何仍在工作区且未归档的会话都会被硬拒绝（0 文件被删除）。
     */
    deleteOrphanSession(rawSessionId: string): Promise<DeleteSessionResult>;
    /**
     * 批量清空第一步：扫描当前已归档会话并签发绑定精确集合的一次性确认令牌（默认 120s 有效）。
     */
    previewArchivedDeletion(): ArchivedDeletionPreview;
    /**
     * 批量清空第二步：校验并立即销毁一次性令牌，复核当前已归档会话集合完全一致后才执行删除。
     */
    deleteArchivedSessions(confirmToken?: string): Promise<DeleteArchivedResult>;
}
//# sourceMappingURL=session-manager.d.ts.map