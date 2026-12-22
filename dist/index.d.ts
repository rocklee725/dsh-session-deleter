/**
 * DeepSeek Harness 独立插件：会话删除助手（dsh-session-deleter）
 * - 不声明强制 inject，确保在任何 DSH 配置下都能安全激活
 * - 卸载时优雅停止本地 HTTP 服务并释放 4319 端口
 */
import { DshSessionManager, resolveDshHome, validateSessionId, type DeleteArchivedResult, type DeleteSessionResult, type SessionListResult, type SessionListSummary, type SessionRecordItem, type WorkspaceRegistryLike } from './session-manager.js';
import { SessionDeleterServer } from './server.js';
export declare const name = "dsh-session-deleter";
export interface SessionDeleterPluginConfig {
    autoStart?: boolean;
    port?: number;
    dshHome?: string;
}
export interface CordisLikeContext {
    get?(key: string): unknown;
    inject?(deps: string[], callback: (childCtx: CordisLikeContext) => unknown): unknown;
    effect(callback: () => (() => void | Promise<void>) | void, label?: string): unknown;
    [key: string]: unknown;
}
export declare function apply(ctx: CordisLikeContext, config?: SessionDeleterPluginConfig): void;
export { DshSessionManager, SessionDeleterServer, resolveDshHome, validateSessionId, type DeleteArchivedResult, type DeleteSessionResult, type SessionListResult, type SessionListSummary, type SessionRecordItem, type WorkspaceRegistryLike, };
//# sourceMappingURL=index.d.ts.map