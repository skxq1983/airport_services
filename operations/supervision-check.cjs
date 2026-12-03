'use strict';
const path = require('node:path'),
  fs = require('node:fs'),
  os = require('node:os'),
  net = require('node:net'),
  assert = require('node:assert/strict'),
  crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process'),
  { once } = require('node:events');
if (process.argv.length !== 4 || process.argv[2] !== '--out' || fs.existsSync(process.argv[3]))
  throw Error('请提供 --out 新报告文件路径');
const root = path.resolve(__dirname, '..'),
  output = path.resolve(process.argv[3]);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatch-watch-check-')),
  data = path.join(temp, 'data'),
  log = path.join(data, 'watch.log');
const env = { ...process.env };
for (const k of Object.keys(env)) if (/^(DISPATCH_|NODE_OPTIONS$)/i.test(k)) delete env[k];
env.DISPATCH_DATA_DIR = data;
env.DISPATCH_HOST = '127.0.0.1';
const startedAt = new Date().toISOString(),
  observations = [];
let monitor,
  supervisor,
  activeService,
  origin,
  readyEvents = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    if (e.code !== 'ESRCH') throw e;
    return false;
  }
};
async function wait(fn, timeout = 12000) {
  const due = Date.now() + timeout;
  while (Date.now() < due) {
    const result = await fn();
    if (result) return result;
    await sleep(100);
  }
  throw new Error('验证等待超时');
}
function launches() {
  if (!fs.existsSync(log)) return [];
  return Array.from(
    fs.readFileSync(log, 'utf8').matchAll(/service launch requested supervisor=(\d+) child=(\d+)/g),
    (m) => ({ supervisor: Number(m[1]), service: Number(m[2]) })
  );
}
async function selectPort() {
  const server = net.createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  await new Promise((r) => server.close(r));
  return port;
}
async function call(route, body, cookie) {
  const res = await fetch(origin + route, {
    method: body ? 'POST' : 'GET',
    headers: {
      ...(body ? { 'Content-Type': 'application/json', Origin: origin } : {}),
      ...(cookie ? { Cookie: cookie } : {})
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(3500)
  });
  return {
    status: res.status,
    body: await res.json(),
    cookie: res.headers.get('set-cookie')?.split(';')[0]
  };
}
async function run() {
  const init = spawnSync(
    process.execPath,
    [path.join(root, 'app', 'admin.cjs'), 'init', '--demo', '--user', 'watch-check'],
    { env, cwd: root, encoding: 'utf8', windowsHide: true, timeout: 20000 }
  );
  assert.equal(init.status, 0, '独立数据初始化失败');
  const secretFile = JSON.parse(init.stdout).secretFile,
    secret = fs
      .readFileSync(secretFile, 'utf8')
      .match(/^password=(.+)$/m)[1]
      .trim();
  fs.unlinkSync(secretFile);
  const port = await selectPort();
  env.DISPATCH_PORT = String(port);
  origin = 'http://127.0.0.1:' + port;
  monitor = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/c', 'watch.cmd'], {
    env,
    cwd: root,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let partial = '';
  monitor.stdout.on('data', (chunk) => {
    partial += chunk.toString();
    const lines = partial.split(/\r?\n/);
    partial = lines.pop();
    for (const l of lines) {
      try {
        const o = JSON.parse(l);
        if (o.status === 'ready' && o.port === port && o.host === '127.0.0.1') readyEvents++;
      } catch {}
    }
  });
  monitor.stderr.on('data', () => {});
  monitor.on('error', (e) => {
    console.error('守护入口异常', e.code);
  });
  const first = await wait(() => {
    const x = launches()[0];
    return x && readyEvents === 1 ? x : null;
  });
  supervisor = first.supervisor;
  activeService = first.service;
  assert.ok(alive(supervisor) && alive(activeService));
  const health = await call('/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.body.status, 'ok');
  observations.push({
    action: '从 Windows 值守入口启动独立演练班次',
    observed: '首个服务子进程就绪，固定回环端口健康检查返回 200 和 ok。'
  });
  const login = await call('/api/login', { username: 'watch-check', password: secret });
  assert.equal(login.status, 200);
  assert.ok(login.cookie);
  const before = await call('/api/state', null, login.cookie),
    t = before.body.view.tasks.find((t) => t.id === 'T01');
  assert.ok(t);
  const cmd = await call(
    '/api/commands',
    {
      id: crypto.randomUUID(),
      version: before.body.version,
      command: { type: 'assign', taskId: 'T01', role: '装卸', staffId: 'P01' }
    },
    login.cookie
  );
  assert.equal(cmd.status, 200);
  const saved = await call('/api/state', null, login.cookie);
  assert.equal(saved.body.version, cmd.body.version);
  const assigned = saved.body.view.tasks.find((t) => t.id === 'T01').assignments;
  assert.ok(assigned.some((a) => a.staffId === 'P01' && a.role === '装卸'));
  observations.push({
    action: '确认演练作业的装卸分工',
    observed: 'T01 的 P01 分工已提交并查回。',
    savedRevision: saved.body.version
  });
  assert.equal(launches().length, 1);
  assert.equal(launches()[0].service, activeService);
  assert.notEqual(activeService, supervisor);
  const interrupted = Date.now();
  process.kill(first.service, 'SIGKILL');
  activeService = null;
  const resumed = await wait(() => {
    const a = launches(),
      x = a[1];
    return a.length === 2 &&
      x.supervisor === supervisor &&
      x.service !== first.service &&
      readyEvents >= 2
      ? x
      : null;
  }, 18000);
  activeService = resumed.service;
  const again = await call('/api/health');
  const elapsed = Date.now() - interrupted;
  assert.equal(again.status, 200);
  assert.equal(again.body.status, 'ok');
  assert.ok(alive(supervisor) && alive(activeService));
  assert.match(fs.readFileSync(log, 'utf8'), /service ended/);
  observations.push({
    action: '仅终止已在本次独立守护日志中确认的首个服务子进程',
    observed: '同一守护进程重新拉起不同服务子进程，原端口恢复 200 和 ok。',
    observedRecoveryMs: elapsed
  });
  const expired = await call('/api/state', null, login.cookie);
  assert.equal(expired.status, 401);
  const renewed = await call('/api/login', { username: 'watch-check', password: secret });
  assert.equal(renewed.status, 200);
  const restored = await call('/api/state', null, renewed.cookie);
  assert.equal(restored.body.version, saved.body.version);
  const t2 = restored.body.view.tasks.find((x) => x.id === 'T01');
  assert.deepEqual(t2.assignments, assigned);
  const audit = await call('/api/audit', null, renewed.cookie);
  assert.ok(
    audit.body.entries.some((x) => x.type === 'assign' && x.version === saved.body.version)
  );
  observations.push({
    action: '重启后重新登录核对版本、逐人分工和受理记录',
    observed: '旧会话失效，重新登录后版本、T01 全部分工内容与重启前一致，原派工受理记录仍可查。',
    restoredRevision: restored.body.version
  });
}
async function cleanup() {
  if (monitor) {
    const events = launches();
    const owner = supervisor || events[0]?.supervisor;
    if (owner && events.every((e) => e.supervisor === owner)) {
      if (alive(owner)) process.kill(owner, 'SIGTERM');
      await wait(() => !alive(owner), 4500);
      const current = events.at(-1)?.service;
      if (current && alive(current)) process.kill(current, 'SIGTERM');
      if (current) await wait(() => !alive(current), 4500);
    }
    if (monitor.exitCode === null && monitor.signalCode === null) monitor.kill('SIGTERM');
    await wait(() => monitor.exitCode !== null || monitor.signalCode !== null, 5000);
  }
  assert.equal(path.dirname(temp).toLowerCase(), os.tmpdir().toLowerCase());
  assert.match(path.basename(temp), /^dispatch-watch-check-[a-zA-Z0-9]+$/);
  fs.rmSync(temp, { recursive: true, force: true });
  assert.ok(!fs.existsSync(temp));
}
(async () => {
  let complete = false;
  try {
    await run();
    complete = true;
  } finally {
    await cleanup();
  }
  if (complete) {
    observations.push({
      action: '结束本次演练实例并清理临时数据',
      observed: '只退出本次守护入口及记录的服务子进程，临时目录已清除。'
    });
    fs.writeFileSync(
      output,
      JSON.stringify(
        {
          result: '通过',
          startedAt,
          completedAt: new Date().toISOString(),
          entry: 'watch.cmd → operations/watch.cjs',
          runtime: process.version,
          scope: '临时演练数据库、独立本地端口；记录的恢复时间是本次观测值。',
          observations
        },
        null,
        2
      ) + '\n',
      { encoding: 'utf8', flag: 'wx' }
    );
    console.log('PASS supervision', observations.length);
  }
})().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
