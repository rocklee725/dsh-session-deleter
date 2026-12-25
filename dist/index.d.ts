/**
 * DeepSeek Harness 独立插件：会话删除助手（dsh-session-deleter）
 * - 不声明强制 inject，确保在任何 DSH 配置下都能安全激活
 * - 若宿主提供同源 webServer，仅挂载 /api/dsh-session-deleter/* 路由且绝不监听旧端口 4319
 * - 卸载时优雅停止路由或本地 HTTP 服务
 */
import { CONFIRM_TOKEN_TTL_MS, DshSessionManager, EVO_COPY_NOTE, resolveDshHome, validateSessionId, type ArchivedDeletionPreview, type DeleteArchivedResult, type DeleteSessionResult, type SessionListResult, type SessionListSummary, type SessionRecordItem, type WorkspaceRegistryLike } from './session-manager.js';
import { CLIENT_HEADER, PLUGIN_ID, PLUGIN_VERSION, ROUTE_PREFIX, SessionDeleterServer, validateIncomingRequest, type WebServerLike, type WebServerRoute } from './server.js';
export declare const name = "dsh-session-deleter";
export interface SessionDeleterPluginConfig {
    autoStart?: boolean;
    standalone?: boolean;
    port?: number;
    dshHome?: string;
    authToken?: string;
}
export interface CordisLikeContext {
    get?(key: string): unknown;
    inject?(deps: string[], callback: (childCtx: CordisLikeContext) => unknown): unknown;
    effect(callback: () => (() => void | Promise<void>) | void, label?: string): unknown;
    [key: string]: unknown;
}
export declare function apply(ctx: CordisLikeContext, config?: SessionDeleterPluginConfig): void;
export { CLIENT_HEADER, CONFIRM_TOKEN_TTL_MS, DshSessionManager, EVO_COPY_NOTE, PLUGIN_ID, PLUGIN_VERSION, ROUTE_PREFIX, SessionDeleterServer, resolveDshHome, validateIncomingRequest, validateSessionId, type ArchivedDeletionPreview, type DeleteArchivedResult, type DeleteSessionResult, type SessionListResult, type SessionListSummary, type SessionRecordItem, type WebServerLike, type WebServerRoute, type WorkspaceRegistryLike, };
//# sourceMappingURL=index.d.ts.map