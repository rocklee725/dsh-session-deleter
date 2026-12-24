/**
 * DSH 会话扫描与安全永久删除管理器
 * - 零第三方运行时依赖，仅使用 Node 内置模块
 * - 严禁直接改写正在运行的 workspace.json；仅通过宿主可选 workspaceRegistry.archiveSession()
 *   停止任务并从侧边栏隐藏，随后安全删除 sessions 与 session_projcache 下对应物理文件
 */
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
    failed: Array<{
        sessionId: string;
        message: string;
    }>;
}
export declare function resolveDshHome(configured?: string): string;
export declare function validateSessionId(id: string): string;
export declare class DshSessionManager {
    readonly dshHome: string;
    private readonly sessionsDir;
    private readonly projCacheDir;
    private workspaceRegistry?;
    constructor(opts?: {
        dshHome?: string;
        workspaceRegistry?: WorkspaceRegistryLike;
    });
    setWorkspaceRegistry(reg?: WorkspaceRegistryLike): void;
    private collectSessionPaths;
    listSessions(): SessionListResult;
    deleteSession(rawSessionId: string, opts?: {
        skipHostArchive?: boolean;
    }): Promise<DeleteSessionResult>;
    deleteArchivedSessions(): Promise<DeleteArchivedResult>;
}
//# sourceMappingURL=session-manager.d.ts.map