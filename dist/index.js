/**
 * DeepSeek Harness 独立插件：会话删除助手（dsh-session-deleter）
 * - 不声明强制 inject，确保在任何 DSH 配置下都能安全激活
 * - 卸载时优雅停止本地 HTTP 服务并释放 4319 端口
 */
import { DshSessionManager, resolveDshHome, validateSessionId, } from './session-manager.js';
import { SessionDeleterServer } from './server.js';
export const name = 'dsh-session-deleter';
export function apply(ctx, config = {}) {
    const initialRegistry = (typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : ctx.workspaceRegistry);
    const manager = new DshSessionManager({
        dshHome: config.dshHome,
        workspaceRegistry: initialRegistry,
    });
    const server = new SessionDeleterServer(manager);
    ctx.effect(() => {
        let injectedDispose;
        if (!initialRegistry && typeof ctx.inject === 'function') {
            const d = ctx.inject(['workspaceRegistry'], (wctx) => {
                const reg = (typeof wctx.get === 'function' ? wctx.get('workspaceRegistry') : wctx.workspaceRegistry);
                if (!reg)
                    return;
                const bind = () => {
                    manager.setWorkspaceRegistry(reg);
                    return () => {
                        manager.setWorkspaceRegistry(undefined);
                    };
                };
                if (typeof wctx.effect === 'function') {
                    wctx.effect(bind, 'dsh-session-deleter:workspaceRegistry');
                    return;
                }
                return bind();
            });
            if (typeof d === 'function') {
                injectedDispose = d;
            }
        }
        if (config.autoStart !== false) {
            server.start(config.port ?? 4319).catch((err) => {
                console.warn('[dsh-session-deleter] 本地清理服务启动失败:', err instanceof Error ? err.message : err);
            });
        }
        return () => {
            if (injectedDispose) {
                try {
                    injectedDispose();
                }
                catch {
                    // 忽略可选注入卸载异常
                }
            }
            return server.stop();
        };
    }, 'dsh-session-deleter:http-server');
}
export { DshSessionManager, SessionDeleterServer, resolveDshHome, validateSessionId, };
//# sourceMappingURL=index.js.map