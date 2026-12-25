/**
 * DSH 会话删除助手 HTTP 服务与同源 webServer 代理注册（零第三方依赖）
 * - 优先挂载到宿主 webServer 同源路径 /api/dsh-session-deleter/*（此时不再监听旧独立端口 4319）
 * - 严格校验 loopback Host、Origin 同源、拒绝 Sec-Fetch-Site: cross-site、移除通配 CORS
 * - 业务接口强制校验 X-DSH-Plugin-Client: dsh-session-deleter
 * - 独立监听模式额外强制 Authorization: Bearer <token>（即使无 Origin 头也不可绕过）
 */
import * as http from 'node:http';
import type { DshSessionManager } from './session-manager.js';
export declare const PLUGIN_ID = "dsh-session-deleter";
export declare const PLUGIN_VERSION = "0.2.0";
export declare const ROUTE_PREFIX = "/api/dsh-session-deleter";
export declare const CLIENT_HEADER = "x-dsh-plugin-client";
export interface WebServerRoute {
    kind: 'exact';
    path: string;
    handler: (req: http.IncomingMessage, res: http.ServerResponse) => Promise<void> | void;
}
export interface WebServerLike {
    register(route: WebServerRoute): (() => void) | void;
}
export type RequestCheckResult = {
    ok: true;
} | {
    ok: false;
    status: number;
    error: string;
};
export declare function validateIncomingRequest(req: http.IncomingMessage, opts: {
    requireClientHeader: boolean;
    bearerToken?: string;
}): {
    ok: true;
} | {
    ok: false;
    status: number;
    error: string;
};
export declare class SessionDeleterServer {
    private readonly manager;
    private readonly authToken;
    private server?;
    private retryTimer?;
    private stopped;
    constructor(manager: DshSessionManager, opts?: {
        authToken?: string;
    });
    getAuthToken(): string;
    private sendJson;
    private readJsonBody;
    private dispatch;
    /**
     * 挂载到 DSH 宿主同源 webServer，返回统一卸载函数。
     */
    registerOnWebServer(web: WebServerLike): () => void;
    private createHttpServer;
    private clearRetryTimer;
    private scheduleTakeoverRetry;
    start(port?: number, opts?: {
        takeoverRetryMs?: number;
    }): Promise<{
        url: string;
        port: number;
        authToken: string;
    }>;
    stop(): Promise<void>;
}
//# sourceMappingURL=server.d.ts.map