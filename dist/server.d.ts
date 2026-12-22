/**
 * DSH 会话删除助手本地 HTTP 服务（仅绑定 127.0.0.1，零第三方依赖）
 */
import type { DshSessionManager } from './session-manager.js';
export declare class SessionDeleterServer {
    private readonly manager;
    private server?;
    private retryTimer?;
    private stopped;
    constructor(manager: DshSessionManager);
    private sendJson;
    private readJsonBody;
    private createHttpServer;
    private clearRetryTimer;
    private scheduleTakeoverRetry;
    start(port?: number, opts?: {
        takeoverRetryMs?: number;
    }): Promise<{
        url: string;
        port: number;
    }>;
    stop(): Promise<void>;
}
//# sourceMappingURL=server.d.ts.map