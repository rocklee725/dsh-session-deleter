/**
 * DSH 会话删除助手 HTTP 服务与同源 webServer 代理注册（零第三方依赖）
 * - 优先挂载到宿主 webServer 同源路径 /api/dsh-session-deleter/*（此时不再监听旧独立端口 4319）
 * - 严格校验 loopback Host、Origin 同源、拒绝 Sec-Fetch-Site: cross-site、移除通配 CORS
 * - 业务接口强制校验 X-DSH-Plugin-Client: dsh-session-deleter
 * - 独立监听模式额外强制 Authorization: Bearer <token>（即使无 Origin 头也不可绕过）
 */
import * as crypto from 'node:crypto';
import * as http from 'node:http';
export const PLUGIN_ID = 'dsh-session-deleter';
export const PLUGIN_VERSION = '0.2.0';
export const ROUTE_PREFIX = '/api/dsh-session-deleter';
export const CLIENT_HEADER = 'x-dsh-plugin-client';
const MAX_BODY_BYTES = 64 * 1024;
const LOOPBACK_HOST_RE = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i;
function getHeaderString(req, name) {
    const val = req.headers[name.toLowerCase()];
    if (typeof val === 'string')
        return val.trim();
    if (Array.isArray(val) && typeof val[0] === 'string')
        return val[0].trim();
    return '';
}
function timingSafeEqualStr(a, b) {
    const ba = Buffer.from(a, 'utf8');
    const bb = Buffer.from(b, 'utf8');
    if (ba.length !== bb.length)
        return false;
    return crypto.timingSafeEqual(ba, bb);
}
export function validateIncomingRequest(req, opts) {
    const host = getHeaderString(req, 'host');
    if (!host || !LOOPBACK_HOST_RE.test(host)) {
        return { ok: false, status: 403, error: 'Forbidden: 非本机 loopback Host' };
    }
    const secFetchSite = getHeaderString(req, 'sec-fetch-site').toLowerCase();
    if (secFetchSite === 'cross-site') {
        return { ok: false, status: 403, error: 'Forbidden: 拒绝跨站请求 (Sec-Fetch-Site: cross-site)' };
    }
    const origin = getHeaderString(req, 'origin');
    if (origin) {
        let originHost = '';
        try {
            originHost = new URL(origin).host;
        }
        catch {
            return { ok: false, status: 403, error: 'Forbidden: 非法的 Origin 请求头' };
        }
        if (originHost.toLowerCase() !== host.toLowerCase()) {
            return { ok: false, status: 403, error: 'Forbidden: Origin 与 Host 不同源' };
        }
    }
    if (opts.bearerToken) {
        const auth = getHeaderString(req, 'authorization');
        const expected = `Bearer ${opts.bearerToken}`;
        if (!auth || !timingSafeEqualStr(auth, expected)) {
            return { ok: false, status: 401, error: 'Unauthorized: 缺少或无效的 Bearer Token' };
        }
    }
    if (opts.requireClientHeader) {
        const clientId = getHeaderString(req, CLIENT_HEADER);
        if (clientId !== PLUGIN_ID) {
            return { ok: false, status: 403, error: `Forbidden: 缺少有效的 ${CLIENT_HEADER} 请求头` };
        }
    }
    return { ok: true };
}
export class SessionDeleterServer {
    manager;
    authToken;
    server;
    retryTimer;
    stopped = false;
    constructor(manager, opts = {}) {
        this.manager = manager;
        const supplied = typeof opts.authToken === 'string' ? opts.authToken.trim() : '';
        this.authToken = supplied || crypto.randomBytes(32).toString('hex');
    }
    getAuthToken() {
        return this.authToken;
    }
    sendJson(res, status, body) {
        const payload = JSON.stringify(body);
        res.writeHead(status, {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Length': Buffer.byteLength(payload),
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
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
    async dispatch(req, res, subPath, mode) {
        const method = (req.method ?? 'GET').toUpperCase();
        const isHealth = method === 'GET' && subPath === '/health';
        const check = validateIncomingRequest(req, {
            requireClientHeader: !isHealth,
            bearerToken: mode === 'standalone' && !isHealth ? this.authToken : undefined,
        });
        if (!check.ok) {
            this.sendJson(res, check.status, { ok: false, error: check.error });
            return;
        }
        if (isHealth) {
            this.sendJson(res, 200, {
                ok: true,
                plugin: PLUGIN_ID,
                version: PLUGIN_VERSION,
                mode,
                authRequired: mode === 'standalone',
            });
            return;
        }
        if (method === 'GET' && subPath === '/sessions') {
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
        if (method === 'POST' && subPath === '/sessions/delete') {
            try {
                const body = await this.readJsonBody(req);
                const sessionId = typeof body.sessionId === 'string' ? body.sessionId : '';
                if (!sessionId.trim()) {
                    this.sendJson(res, 400, { ok: false, error: '缺少有效的 sessionId' });
                    return;
                }
                const result = await this.manager.deleteSession(sessionId);
                this.sendJson(res, result.ok ? 200 : 409, result);
            }
            catch (err) {
                this.sendJson(res, 400, {
                    ok: false,
                    error: err instanceof Error ? err.message : String(err),
                });
            }
            return;
        }
        if (method === 'POST' && subPath === '/sessions/delete-orphan') {
            try {
                const body = await this.readJsonBody(req);
                const sessionId = typeof body.sessionId === 'string' ? body.sessionId : '';
                if (!sessionId.trim()) {
                    this.sendJson(res, 400, { ok: false, error: '缺少有效的 sessionId' });
                    return;
                }
                const result = await this.manager.deleteOrphanSession(sessionId);
                this.sendJson(res, result.ok ? 200 : 409, result);
            }
            catch (err) {
                this.sendJson(res, 400, {
                    ok: false,
                    error: err instanceof Error ? err.message : String(err),
                });
            }
            return;
        }
        if (method === 'POST' && subPath === '/sessions/delete-archived/preview') {
            try {
                const preview = this.manager.previewArchivedDeletion();
                this.sendJson(res, 200, preview);
            }
            catch (err) {
                this.sendJson(res, 500, {
                    ok: false,
                    error: err instanceof Error ? err.message : String(err),
                });
            }
            return;
        }
        if (method === 'POST' && subPath === '/sessions/delete-archived') {
            try {
                const body = await this.readJsonBody(req);
                const confirmToken = typeof body.confirmToken === 'string' ? body.confirmToken : '';
                const result = await this.manager.deleteArchivedSessions(confirmToken);
                const status = result.ok
                    ? 200
                    : result.code === 'CONFIRM_TOKEN_REQUIRED'
                        ? 400
                        : 409;
                this.sendJson(res, status, result);
            }
            catch (err) {
                this.sendJson(res, 400, {
                    ok: false,
                    error: err instanceof Error ? err.message : String(err),
                });
            }
            return;
        }
        this.sendJson(res, 404, { ok: false, error: 'Not Found' });
    }
    /**
     * 挂载到 DSH 宿主同源 webServer，返回统一卸载函数。
     */
    registerOnWebServer(web) {
        const routes = [
            { subPath: '/health' },
            { subPath: '/sessions' },
            { subPath: '/sessions/delete' },
            { subPath: '/sessions/delete-orphan' },
            { subPath: '/sessions/delete-archived/preview' },
            { subPath: '/sessions/delete-archived' },
        ];
        const disposers = [];
        for (const r of routes) {
            const dispose = web.register({
                kind: 'exact',
                path: `${ROUTE_PREFIX}${r.subPath}`,
                handler: (req, res) => this.dispatch(req, res, r.subPath, 'webserver'),
            });
            if (typeof dispose === 'function') {
                disposers.push(dispose);
            }
        }
        return () => {
            while (disposers.length > 0) {
                const fn = disposers.pop();
                try {
                    fn?.();
                }
                catch {
                    // 忽略路由卸载异常
                }
            }
        };
    }
    createHttpServer() {
        return http.createServer((req, res) => {
            const url = new URL(req.url ?? '/', 'http://127.0.0.1');
            let subPath = '';
            if (url.pathname.startsWith(`${ROUTE_PREFIX}/`)) {
                subPath = url.pathname.slice(ROUTE_PREFIX.length);
            }
            else if (url.pathname.startsWith('/api/')) {
                subPath = url.pathname.slice('/api'.length);
            }
            if (!subPath) {
                this.sendJson(res, 404, { ok: false, error: 'Not Found' });
                return;
            }
            this.dispatch(req, res, subPath, 'standalone').catch((err) => {
                this.sendJson(res, 500, {
                    ok: false,
                    error: err instanceof Error ? err.message : String(err),
                });
            });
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
            return {
                url: `http://127.0.0.1:${addr.port}`,
                port: addr.port,
                authToken: this.authToken,
            };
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
                return { url: `http://127.0.0.1:${port}`, port, authToken: this.authToken };
            }
            throw err;
        }
        this.clearRetryTimer();
        this.server = server;
        const addr = server.address();
        return {
            url: `http://127.0.0.1:${addr.port}`,
            port: addr.port,
            authToken: this.authToken,
        };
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