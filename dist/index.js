/**
 * DeepSeek Harness 独立插件：会话删除助手（dsh-session-deleter）
 * - 不声明强制 inject，确保在任何 DSH 配置下都能安全激活
 * - 若宿主提供同源 webServer，仅挂载 /api/dsh-session-deleter/* 路由且绝不监听旧端口 4319
 * - 卸载时优雅停止路由或本地 HTTP 服务
 */
import { CONFIRM_TOKEN_TTL_MS, DshSessionManager, EVO_COPY_NOTE, resolveDshHome, validateSessionId, } from './session-manager.js';
import { CLIENT_HEADER, PLUGIN_ID, PLUGIN_VERSION, ROUTE_PREFIX, SessionDeleterServer, validateIncomingRequest, } from './server.js';
export const name = PLUGIN_ID;
function getWebServer(ctx) {
    const candidate = (typeof ctx.get === 'function' ? ctx.get('webServer') : ctx.webServer);
    if (candidate && typeof candidate.register === 'function') {
        return candidate;
    }
    return undefined;
}
export function apply(ctx, config = {}) {
    const initialRegistry = (typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : ctx.workspaceRegistry);
    const manager = new DshSessionManager({
        dshHome: config.dshHome,
        workspaceRegistry: initialRegistry,
    });
    const server = new SessionDeleterServer(manager, { authToken: config.authToken });
    ctx.effect(() => {
        let injectedRegDispose;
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
                injectedRegDispose = d;
            }
        }
        let webDispose;
        let injectedWebDispose;
        const mountWeb = (ws) => {
            void server.stop();
            const off = server.registerOnWebServer(ws);
            return () => {
                try {
                    off();
                }
                catch {
                    // 忽略路由卸载异常
                }
            };
        };
        const webServer = getWebServer(ctx);
        if (webServer) {
            // 宿主同源代理已就绪：绝不绑定旧独立端口 4319，防止绕过同源鉴权
            webDispose = mountWeb(webServer);
        }
        else if (typeof ctx.inject === 'function') {
            // 兼容 DSH 桌面端延迟就绪的 webServer；仅显式 standalone: true 时才监听旧端口
            const d = ctx.inject(['webServer'], (wctx) => {
                const svc = getWebServer(wctx);
                if (!svc)
                    return;
                if (typeof wctx.effect === 'function') {
                    return wctx.effect(() => mountWeb(svc), 'dsh-session-deleter:webServer');
                }
                return mountWeb(svc);
            });
            if (typeof d === 'function')
                injectedWebDispose = d;
            if (config.standalone === true && config.autoStart !== false) {
                server.start(config.port ?? 4319).catch((err) => {
                    console.warn('[dsh-session-deleter] 本地清理服务独立模式启动失败:', err instanceof Error ? err.message : err);
                });
            }
        }
        else if (config.autoStart !== false) {
            server.start(config.port ?? 4319).catch((err) => {
                console.warn('[dsh-session-deleter] 本地清理服务启动失败:', err instanceof Error ? err.message : err);
            });
        }
        return () => {
            if (injectedRegDispose) {
                try {
                    injectedRegDispose();
                }
                catch {
                    // 忽略可选注入卸载异常
                }
            }
            if (injectedWebDispose) {
                try {
                    injectedWebDispose();
                }
                catch {
                    // 忽略可选注入卸载异常
                }
            }
            if (webDispose) {
                try {
                    webDispose();
                }
                catch {
                    // 忽略路由卸载异常
                }
            }
            return server.stop();
        };
    }, 'dsh-session-deleter:http-server');
}
export { CLIENT_HEADER, CONFIRM_TOKEN_TTL_MS, DshSessionManager, EVO_COPY_NOTE, PLUGIN_ID, PLUGIN_VERSION, ROUTE_PREFIX, SessionDeleterServer, resolveDshHome, validateIncomingRequest, validateSessionId, };
//# sourceMappingURL=index.js.map