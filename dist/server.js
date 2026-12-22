/**
 * DSH 会话删除助手本地 HTTP 服务（仅绑定 127.0.0.1，零第三方依赖）
 */
import * as http from 'node:http';
const CORS_HEADERS = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
};
const MAX_BODY_BYTES = 64 * 1024;
export class SessionDeleterServer {
    manager;
    server;
    retryTimer;
    stopped = false;
    constructor(manager) {
        this.manager = manager;
    }
    sendJson(res, status, body) {
        const payload = JSON.stringify(body);
        res.writeHead(status, {
            ...CORS_HEADERS,
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Length': Buffer.byteLength(payload),
        });
        res.end(payload);
    }
    readJsonBody(req) {
        return new Promise((resolve, reject) => {
            let bytes = 0;
            const chunks = [];
            req.on('data', (chunk) => {
                bytes += chunk.length;
                if (bytes > MAX_BODY_BYTES) {
                    req.destroy();
                    reject(new Error('请求体过大'));
                    return;
                }
                chunks.push(chunk);
            });
            req.on('end', () => {
                const text = Buffer.concat(chunks).toString('utf8').trim();
                if (!text) {
                    resolve({});
                    return;
                }
                try {
                    const parsed = JSON.parse(text);
                    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                        reject(new Error('请求体必须是 JSON 对象'));
                        return;
                    }
                    resolve(parsed);
                }
                catch {
                    reject(new Error('无法解析 JSON 请求体'));
                }
            });
            req.on('error', reject);
        });
    }
    createHttpServer() {
        return http.createServer((req, res) => {
            const method = req.method ?? 'GET';
            const url = new URL(req.url ?? '/', 'http://127.0.0.1');
            if (method === 'OPTIONS') {
                res.writeHead(204, CORS_HEADERS);
                res.end();
                return;
            }
            if (method === 'GET' && url.pathname === '/api/health') {
                this.sendJson(res, 200, {
                    ok: true,
                    plugin: 'dsh-session-deleter',
                    version: '0.1.1',
                });
                return;
            }
            if (method === 'GET' && url.pathname === '/api/sessions') {
                try {
                    this.sendJson(res, 200, this.manager.listSessions());
                }
                catch (err) {
                    this.sendJson(res, 500, {
                        ok: false,
                        error: err instanceof Error ? err.message : String(err),
                    });
                }
                return;
            }
            if (method === 'POST' && url.pathname === '/api/sessions/delete') {
                this.readJsonBody(req)
                    .then(async (body) => {
                    const sessionId = typeof body.sessionId === 'string' ? body.sessionId : '';
                    if (!sessionId.trim()) {
                        this.sendJson(res, 400, { ok: false, error: '缺少有效的 sessionId' });
                        return;
                    }
                    const result = await this.manager.deleteSession(sessionId);
                    this.sendJson(res, 200, result);
                })
                    .catch((err) => {
                    this.sendJson(res, 400, {
                        ok: false,
                        error: err instanceof Error ? err.message : String(err),
                    });
                });
                return;
            }
            if (method === 'POST' && url.pathname === '/api/sessions/delete-archived') {
                this.manager
                    .deleteArchivedSessions()
                    .then((result) => this.sendJson(res, 200, result))
                    .catch((err) => {
                    this.sendJson(res, 500, {
                        ok: false,
                        error: err instanceof Error ? err.message : String(err),
                    });
                });
                return;
            }
            this.sendJson(res, 404, { ok: false, error: 'Not Found' });
        });
    }
    clearRetryTimer() {
        if (this.retryTimer) {
            clearTimeout(this.retryTimer);
            this.retryTimer = undefined;
        }
    }
    scheduleTakeoverRetry(port, retryMs) {
        if (this.stopped || this.server || port === 0)
            return;
        this.clearRetryTimer();
        const timer = setTimeout(async () => {
            this.retryTimer = undefined;
            if (this.stopped || this.server)
                return;
            const server = this.createHttpServer();
            try {
                await new Promise((resolve, reject) => {
                    server.once('error', reject);
                    server.listen(port, '127.0.0.1', () => resolve());
                });
                if (this.stopped) {
                    server.close();
                    return;
                }
                this.server = server;
            }
            catch (err) {
                const code = err?.code;
                if (code === 'EADDRINUSE') {
                    this.scheduleTakeoverRetry(port, retryMs);
                }
            }
        }, Math.max(50, retryMs));
        if (typeof timer.unref === 'function') {
            timer.unref();
        }
        this.retryTimer = timer;
    }
    async start(port = 4319, opts = {}) {
        this.stopped = false;
        if (this.server) {
            const addr = this.server.address();
            return { url: `http://127.0.0.1:${addr.port}`, port: addr.port };
        }
        const server = this.createHttpServer();
        try {
            await new Promise((resolve, reject) => {
                server.once('error', reject);
                server.listen(port, '127.0.0.1', () => resolve());
            });
        }
        catch (err) {
            const code = err?.code;
            if (code === 'EADDRINUSE' && port !== 0) {
                const retryMs = opts.takeoverRetryMs ?? 5000;
                this.scheduleTakeoverRetry(port, retryMs);
                return { url: `http://127.0.0.1:${port}`, port };
            }
            throw err;
        }
        this.clearRetryTimer();
        this.server = server;
        const addr = server.address();
        return { url: `http://127.0.0.1:${addr.port}`, port: addr.port };
    }
    async stop() {
        this.stopped = true;
        this.clearRetryTimer();
        if (!this.server)
            return;
        const s = this.server;
        this.server = undefined;
        await new Promise((resolve, reject) => {
            s.close((err) => (err ? reject(err) : resolve()));
        });
    }
}
//# sourceMappingURL=server.js.map