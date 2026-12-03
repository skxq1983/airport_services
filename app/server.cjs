'use strict';
const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const scrypt = promisify(crypto.scrypt);
const store = require('./storage.cjs');
const { Fault } = store;
const reviews = require('./review-desk.cjs');

const staticFiles = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/review.html', ['review.html', 'text/html; charset=utf-8']],
  ['/review.js', ['review.js', 'text/javascript; charset=utf-8']],
  ['/review.css', ['review.css', 'text/css; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/workflows.js', ['workflows.js', 'text/javascript; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']]
]);
const hours = 60 * 60 * 1000;
function send(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}
async function body(req, max) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || ''))
    throw new Fault(415, 'CONTENT_TYPE', '只接受 JSON 请求');
  const declared = Number(req.headers['content-length']);
  if (declared > max) throw new Fault(413, 'BODY_SIZE', '请求内容过大');
  let bytes = 0,
    chunks = [];
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > max) throw new Fault(413, 'BODY_SIZE', '请求内容过大');
    chunks.push(chunk);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error();
    return data;
  } catch {
    throw new Fault(400, 'BAD_JSON', '请求必须是有效 JSON 对象');
  }
}
function safeInt(value, min, max) {
  if (!/^\d+$/.test(String(value))) throw new Fault(400, 'BAD_QUERY', '查询范围不正确');
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max)
    throw new Fault(400, 'BAD_QUERY', '查询范围不正确');
  return n;
}
function boot(options = {}) {
  const domain = options.domain || require('./domain.cjs');
  const dir = options.dir || store.configuredDir(),
    host = options.host || process.env.DISPATCH_HOST || '127.0.0.1';
  const port = Number(options.port ?? process.env.DISPATCH_PORT ?? 8766);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('监听端口无效');
  const local = ['127.0.0.1', '::1', 'localhost'].includes(host);
  const cert = process.env.DISPATCH_TLS_CERT,
    key = process.env.DISPATCH_TLS_KEY;
  if (Boolean(cert) !== Boolean(key) || (!local && !cert))
    throw new Error('非本机监听须设置 DISPATCH_TLS_CERT 和 DISPATCH_TLS_KEY；可使用本机反向代理');
  const tls = cert
    ? { cert: fs.readFileSync(cert), key: fs.readFileSync(key), minVersion: 'TLSv1.2' }
    : null;
  const publicOrigin = options.publicOrigin || process.env.DISPATCH_PUBLIC_ORIGIN || '';
  if (publicOrigin) {
    const origin = new URL(publicOrigin);
    if (origin.protocol !== 'https:' || origin.origin !== publicOrigin)
      throw new Error('公开地址须为完整 HTTPS 来源，仅含主机及可选端口');
  }
  const release = store.lease(dir, 'service');
  let db;
  try {
    db = store.dbOpen(dir);
    store.snapshot(db);
  } catch (e) {
    if (db) db.close();
    release();
    throw e;
  }
  const sessions = new Map(),
    throttles = new Map();
  let activeLogins = 0;
  const hashSession = (token) => crypto.createHash('sha256').update(token).digest('hex');
  const sessionCookie = (token, age) =>
    'dispatch_session=' +
    token +
    '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' +
    age +
    (tls || publicOrigin ? '; Secure' : '');
  const dummySalt = crypto.randomBytes(16).toString('hex'),
    dummyHash = crypto.randomBytes(32);
  function getCookie(req) {
    const cookie =
      (req.headers.cookie || '')
        .split(';')
        .map((c) => c.trim())
        .find((c) => c.startsWith('dispatch_session=')) || '';
    const token = cookie.slice('dispatch_session='.length);
    return /^[A-Za-z0-9_-]{43}$/.test(token) ? hashSession(token) : '';
  }
  function identity(req) {
    const sid = getCookie(req),
      session = sessions.get(sid);
    if (!session || session.until <= Date.now()) {
      sessions.delete(sid);
      throw new Fault(401, 'LOGIN_REQUIRED', '请先登录');
    }
    const row = db
      .prepare('SELECT id,role,team,staff,enabled,epoch FROM users WHERE id=?')
      .get(session.user);
    if (!row?.enabled || row.epoch !== session.epoch) {
      sessions.delete(sid);
      throw new Fault(401, 'SESSION_INVALID', '账号授权已变更，请重新登录');
    }
    return store.actorOf(row);
  }
  async function login(req, res) {
    const data = await body(req, 4096);
    if (
      typeof data.username !== 'string' ||
      typeof data.password !== 'string' ||
      data.username.length > 64 ||
      data.password.length > 2048
    )
      throw new Fault(400, 'INVALID_LOGIN', '账号或口令格式无效');
    const now = Date.now(),
      ip = String(req.socket.remoteAddress);
    for (const [k, v] of throttles) if (v.until <= now) throttles.delete(k);
    const keys = ['ip:' + ip, 'user:' + data.username];
    if (
      activeLogins >= 4 ||
      keys.some((k, i) => (throttles.get(k)?.n || 0) >= (i ? 8 : 64)) ||
      throttles.size > 10000
    )
      throw new Fault(429, 'LOGIN_LIMIT', '登录暂时受限，请稍后重试');
    const row = db.prepare('SELECT * FROM users WHERE id=?').get(data.username);
    let valid;
    try {
      activeLogins++;
      const key = await scrypt(data.password, Buffer.from(row?.salt || dummySalt, 'hex'), 32, {
        N: 32768,
        r: 8,
        p: 1,
        maxmem: 64 * 1024 * 1024
      });
      valid = crypto.timingSafeEqual(key, row ? Buffer.from(row.secret, 'hex') : dummyHash);
    } finally {
      activeLogins--;
    }
    if (!valid || row?.enabled !== 1) {
      for (const k of keys) {
        const v = throttles.get(k) || { n: 0, until: now + 15 * 60 * 1000 };
        v.n++;
        throttles.set(k, v);
      }
      throw new Fault(401, 'INVALID_LOGIN', '账号或口令不正确');
    }
    const live = db.prepare('SELECT * FROM users WHERE id=?').get(row.id);
    if (!live?.enabled || live.epoch !== row.epoch)
      throw new Fault(401, 'SESSION_INVALID', '账号授权已变更，请重新登录');
    throttles.delete(keys[1]);
    for (const [k, v] of sessions) if (v.until <= now) sessions.delete(k);
    if (sessions.size >= 4096) throw new Fault(503, 'SESSION_LIMIT', '在线会话已满，请稍后重试');
    const token = crypto.randomBytes(32).toString('base64url');
    sessions.delete(getCookie(req));
    sessions.set(hashSession(token), {
      user: row.id,
      epoch: row.epoch,
      until: Date.now() + 8 * hours
    });
    const actor = store.actorOf(row);
    store.audit(db, actor, 'login');
    res.setHeader('Set-Cookie', sessionCookie(token, 8 * 3600));
    send(res, 200, { actor });
  }
  async function handle(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'"
    );
    try {
      const authority = String(req.headers.host || '');
      if (!authority || /[\/\\@?#\s]/.test(authority)) throw new Fault(400, 'HOST', '访问地址无效');
      const expected = (tls ? 'https://' : 'http://') + authority;
      const url = new URL(req.url, expected);
      if (url.origin !== new URL(expected).origin)
        throw new Fault(403, 'ORIGIN', '请使用当前服务地址访问');
      // A loopback listener may be used behind an HTTPS reverse proxy. The proxy must preserve
      // the public Host and explicitly name its browser origin in DISPATCH_PUBLIC_ORIGIN.
      const localAddress = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
      if (
        publicOrigin &&
        authority !== new URL(publicOrigin).host &&
        !(localAddress && req.method === 'GET' && url.pathname === '/api/health')
      )
        throw new Fault(403, 'HOST', '请使用已配置的公开服务地址');
      if (!tls && !publicOrigin && !localAddress)
        throw new Fault(403, 'HOST', '请使用已配置的本机服务地址');
      if (req.method === 'POST' && req.headers.origin) {
        if (req.headers.origin !== (publicOrigin || url.origin))
          throw new Fault(403, 'ORIGIN', '不接受跨站变更请求');
      }
      if (req.method === 'GET' && staticFiles.has(url.pathname)) {
        const [name, ct] = staticFiles.get(url.pathname);
        const content = fs.readFileSync(path.join(__dirname, 'public', name));
        res.writeHead(200, { 'Content-Type': ct, 'Content-Length': content.length });
        res.end(content);
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/health') {
        db.prepare('SELECT version FROM revisions ORDER BY version DESC LIMIT 1').get();
        send(res, 200, { status: 'ok' });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/login') {
        await login(req, res);
        return;
      }
      if (!url.pathname.startsWith('/api/')) throw new Fault(404, 'NOT_FOUND', '资源不存在');
      const actor = identity(req);
      if (url.pathname === '/api/review' && ['GET', 'POST'].includes(req.method)) {
        reviews.authorize(actor);
        if (req.method === 'GET') {
          const snap = store.snapshot(db);
          send(res, 200, {
            actor: actor.id,
            version: snap.version,
            reports: reviews.reports(snap.state)
          });
        } else {
          const input = await body(req, 2 * store.MAX_STATE_BYTES + 65536);
          // Offline files are inspected only in this request. A frozen selection is read
          // again at submission so a changed database cannot silently select another report.
          const current = input.source?.frozenId ? store.snapshot(db).state : {};
          send(res, 200, reviews.runReview(current, input));
        }
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/logout') {
        sessions.delete(getCookie(req));
        res.setHeader('Set-Cookie', sessionCookie('', 0));
        send(res, 200, { ok: true });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/state') {
        const v = url.searchParams.get('version');
        if (v !== null && actor.role === 'crew')
          throw new Fault(403, 'DENIED', '当前岗位仅可查看有效分工');
        const snap = store.snapshot(
          db,
          v === null ? undefined : safeInt(v, 0, Number.MAX_SAFE_INTEGER)
        );
        const view = domain.view(
          snap.state,
          actor,
          v === null ? { reviewAt: new Date().toISOString() } : {}
        );
        send(res, 200, { version: snap.version, view, actor });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/audit') {
        if (actor.role === 'crew') throw new Fault(403, 'DENIED', '当前岗位无权查看全班操作记录');
        const limit = safeInt(url.searchParams.get('limit') || '50', 1, 200);
        const before = safeInt(
          url.searchParams.get('before') || String(Number.MAX_SAFE_INTEGER),
          1,
          Number.MAX_SAFE_INTEGER
        );
        const entries = db
          .prepare(
            'SELECT seq,at,actor,role,type,version FROM audit WHERE seq<? ORDER BY seq DESC LIMIT ?'
          )
          .all(before, limit);
        send(res, 200, { entries });
        return;
      }
      if (req.method === 'POST' && ['/api/import', '/api/commands'].includes(url.pathname)) {
        const isImport = url.pathname === '/api/import';
        if ((isImport && actor.role !== 'supervisor') || actor.role === 'viewer')
          throw new Fault(403, 'DENIED', '当前岗位无权修改分工');
        const data = await body(req, isImport ? store.MAX_STATE_BYTES + 8192 : 65536);
        const result = store.mutate(db, domain, identity(req), data, isImport);
        send(res, 200, result);
        return;
      }
      throw new Fault(404, 'NOT_FOUND', '资源不存在');
    } catch (e) {
      if (res.headersSent || res.destroyed) return;
      if (e instanceof Fault) {
        send(res, e.status, { code: e.code, error: e.message });
        return;
      }
      console.error(
        JSON.stringify({
          at: new Date().toISOString(),
          level: 'error',
          event: 'request_failed',
          name: e.name,
          code: e.code || 'INTERNAL'
        })
      );
      send(res, 500, { code: 'INTERNAL', error: '服务暂时无法完成请求，请核实当前分工后再试' });
    }
  }
  const server = tls ? https.createServer(tls, handle) : http.createServer(handle);
  server.requestTimeout = 30_000;
  server.headersTimeout = 15_000;
  server.keepAliveTimeout = 5000;
  server.maxHeadersCount = 64;
  let closed = false;
  function cleanup() {
    if (closed) return;
    closed = true;
    sessions.clear();
    try {
      db.close();
    } finally {
      release();
    }
  }
  server.once('close', cleanup);
  server.once('error', () => {
    if (!server.listening) cleanup();
  });
  try {
    server.listen(port, host);
  } catch (e) {
    cleanup();
    throw e;
  }
  return server;
}
if (require.main === module) {
  try {
    const server = boot();
    server.on('listening', () => {
      const addr = server.address();
      console.log(JSON.stringify({ status: 'ready', host: addr.address, port: addr.port }));
    });
    server.on('error', (e) => {
      console.error('服务启动失败：' + e.message);
      process.exitCode = 1;
    });
    function close() {
      server.close();
      server.closeIdleConnections();
    }
    process.on('SIGINT', close);
    process.on('SIGTERM', close);
  } catch (e) {
    console.error('服务未启动：' + e.message);
    process.exitCode = 1;
  }
}
module.exports = { boot };
