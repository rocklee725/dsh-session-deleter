/**
 * DeepSeek Harness 独立插件：会话删除助手（dsh-session-deleter）
 * - 不声明强制 inject，确保在任何 DSH 配置下都能安全激活
 * - 卸载时优雅停止本地 HTTP 服务并释放 4319 端口
 */
import { DshSessionManager, resolveDshHome, validateSessionId, } from './session-manager.js';
import { SessionDeleterServer } from './server.js';
export const name = 'dsh-session-deleter';
export function apply(ctx, config = {}) {
    const workspaceRegistry = (typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : ctx.workspaceRegistry);
    const manager = new DshSessionManager({
        dshHome: config.dshHome,
        workspaceRegistry,
    });
    const server = new SessionDeleterServer(manager);
    ctx.effect(() => {
        if (config.autoStart !== false) {
            server.start(config.port ?? 4319).catch((err) => {
                console.warn('[dsh-session-deleter] 本地清理服务启动失败:', err instanceof Error ? err.message : err);
            });
        }
        return () => server.stop();
    }, 'dsh-session-deleter:http-server');
}
export { DshSessionManager, SessionDeleterServer, resolveDshHome, validateSessionId, };
//# sourceMappingURL=index.js.map