'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const { performance } = require('node:perf_hooks');
const { sample } = require('../app/performance.cjs');
const domain = require('../app/domain.cjs');
const store = require('../app/storage.cjs');

const round = (value) => Number(value.toFixed(3));
const operator = { id: 'bench-dispatch', role: 'dispatcher' };
function initialize(dir, s) {
  const credentials = {};
  const db = store.dbOpen(dir, true);
  try {
    store.transaction(db, () => {
      store.initial(db, s, domain);
      for (const [id, role] of [
        ['bench-setup', 'supervisor'],
        [operator.id, operator.role]
      ]) {
        const password = crypto.randomBytes(32).toString('base64url');
        store.makeAccount(db, id, role, '', '', password);
        credentials[role] = { username: id, password };
      }
    });
  } finally {
    db.close();
  }
  return credentials;
}
async function runServer(dir) {
  const { boot } = require('../app/server.cjs');
  const srv = boot({ dir, host: '127.0.0.1', port: 0 });
  const close = () => {
    srv.close();
    srv.closeIdleConnections();
  };
  process.once('disconnect', close);
  await once(srv, 'listening');
  process.send({ port: srv.address().port });
}
async function start(dir) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^(DISPATCH_|NODE_OPTIONS$)/i.test(key)) delete env[key];
  const child = fork(__filename, ['--server', dir], {
    env,
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'inherit', 'ipc']
  });
  try {
    const port = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => finish(new Error('临时服务准备超时')), 20000);
      function finish(err, value) {
        clearTimeout(timeout);
        child.off('error', error);
        child.off('exit', exit);
        child.off('message', message);
        if (err) reject(err);
        else resolve(value);
      }
      const error = (e) => finish(e),
        exit = () => finish(new Error('临时服务提前结束'));
      const message = (m) =>
        Number.isInteger(m?.port) && m.port > 0
          ? finish(null, m.port)
          : finish(new Error('服务未提供端口'));
      child.once('error', error);
      child.once('exit', exit);
      child.once('message', message);
    });
    return { child, origin: 'http://127.0.0.1:' + port };
  } catch (e) {
    await stop(child);
    throw e;
  }
}
async function stop(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const ended = once(child, 'exit');
  if (child.connected) child.disconnect();
  else child.kill();
  const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
  try {
    await ended;
  } finally {
    clearTimeout(timer);
  }
}
async function request(origin, endpoint, cookie, payload) {
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  if (payload !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(origin + endpoint, {
    method: payload === undefined ? 'GET' : 'POST',
    headers,
    body: payload === undefined ? undefined : JSON.stringify(payload),
    signal: AbortSignal.timeout(60000)
  });
  const data = await res.json();
  assert.equal(res.status, 200, endpoint + ' 返回 ' + res.status + ' ' + (data.error || ''));
  return { data, cookie: res.headers.get('set-cookie')?.split(';')[0] };
}
async function measure(name, runs, prepare, perform) {
  const samples = [];
  for (let i = 0; i < runs + 2; i++) {
    await prepare();
    const start = performance.now();
    await perform();
    if (i >= 2) samples.push(round(performance.now() - start));
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const m = Math.floor(sorted.length / 2);
  return {
    name,
    runs,
    unit: 'ms',
    median: sorted.length % 2 ? sorted[m] : round((sorted[m - 1] + sorted[m]) / 2),
    p95: sorted[Math.ceil(0.95 * runs) - 1],
    max: sorted.at(-1),
    samples
  };
}
async function benchmark(tasks = 120, staff = 48, runs = 20) {
  if (!Number.isInteger(runs) || runs < 20 || runs > 200) throw Error('各操作重复次数须为20至200');
  const s = sample(tasks, staff),
    epoch = Date.parse(s.asOf);
  const at = new Date(epoch + 60000).toISOString();
  const assign = { type: 'assign', taskId: 'T1', staffId: 'P1', role: '监装', at };
  const change = {
    type: 'changeFlight',
    flightId: 'F0',
    scheduledAt: new Date(epoch + 42 * 60000).toISOString(),
    at
  };
  const initial = domain.view(s, operator);
  const expected = domain.apply(s, change, operator);
  const reopened = new Set(
    expected.history.filter((h) => h.type === 'review').map((h) => h.taskId)
  );
  const prefix = path.join(os.tmpdir(), 'airport-http-measure-');
  const dir = fs.mkdtempSync(prefix);
  let server,
    version = 0,
    assignVersion = 0,
    changeVersion = 0;
  const cookies = {};
  try {
    const users = initialize(dir, s);
    server = await start(dir);
    for (const role of ['supervisor', 'dispatcher']) {
      const res = await request(server.origin, '/api/login', null, users[role]);
      assert.equal(res.data.actor.role, role);
      assert.ok(res.cookie);
      cookies[role] = res.cookie;
    }
    async function read() {
      const { data } = await request(server.origin, '/api/state', cookies.dispatcher);
      assert.equal(data.actor.id, operator.id);
      assert.equal(data.version, version);
      assert.equal(data.view.tasks.length, tasks);
      return data.view;
    }
    async function write(endpoint, role, payload) {
      const { data } = await request(server.origin, endpoint, cookies[role], {
        ...payload,
        id: crypto.randomUUID(),
        version
      });
      assert.equal(data.replayed, false);
      assert.equal(data.version, version + 1);
      version = data.version;
    }
    const reset = () => write('/api/import', 'supervisor', { state: s });
    const measures = [];
    measures.push(
      await measure(
        '打开班次清单与候选',
        runs,
        async () => {},
        async () => {
          const v = await read();
          assert.equal(v.summary.gaps, initial.summary.gaps);
          assert.equal(v.tasks[0].candidates['装卸'].length, staff);
        }
      )
    );
    measures.push(
      await measure('确认单项分工并读取已提交结果', runs, reset, async () => {
        await write('/api/commands', 'dispatcher', { command: assign });
        const v = await read();
        const target = v.tasks.find((t) => t.id === assign.taskId);
        assert.equal(target.assignments.length, 1);
        assert.equal(target.assignments[0].staffId, assign.staffId);
        assert.equal(v.summary.gaps, initial.summary.gaps - 1);
        assignVersion = version;
      })
    );
    measures.push(
      await measure('改时复核并读取已提交结果', runs, reset, async () => {
        await write('/api/commands', 'dispatcher', { command: change });
        const v = await read();
        assert.equal(v.flights[0].scheduledAt, change.scheduledAt);
        assert.equal(v.tasks[0].start, change.scheduledAt);
        assert.deepEqual(
          new Set(v.history.filter((h) => h.type === 'review').map((h) => h.taskId)),
          reopened
        );
        changeVersion = version;
      })
    );
    await stop(server.child);
    server = null;
    // Reopen the database after the service process has exited and verify both kinds of committed change.
    const db = store.dbOpen(dir);
    try {
      assert.equal(store.snapshot(db, assignVersion).state.tasks[1].assignments[0].staffId, 'P1');
      assert.equal(
        store.snapshot(db, changeVersion).state.flights[0].scheduledAt,
        change.scheduledAt
      );
      assert.equal(store.snapshot(db).version, version);
      const count = db.prepare('SELECT count(*) AS n FROM audit WHERE type=? AND actor=?');
      for (const type of ['assign', 'changeFlight'])
        assert.equal(count.get(type, operator.id).n, runs + 2);
    } finally {
      db.close();
    }
    return {
      title: '本机回环单席位业务接口容量观测',
      generatedAt: new Date().toISOString(),
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      scope:
        '独立服务进程、随机本机回环端口、独立临时SQLite数据库、真实账号登录。每次请求验证会话及账号权限；写操作包含正式事务提交、审计、再次请求、客户端完整接收与解析结果。',
      timing:
        '已登录的调度员从发起业务请求到完整取得并核实可见结果。登录、预置样本、两次预热和最终停服后独立复读在计时之外。写操作每次先将相同样本导入隔离测试库并使用新操作流水号。',
      excluded: [
        '浏览器绘制与交互',
        '远程网络与TLS代理',
        '机场真实数据、硬件及接口',
        '多席并发排队'
      ],
      sampling:
        '每类独立重复，毫秒保留三位。偶数样本的中位数取中央两项平均，P95取升序第ceil(0.95n)项。',
      workload: {
        flights: s.flights.length,
        tasks,
        staff,
        concurrentOperators: 1,
        roles: 3,
        initialAssignments: tasks - initial.summary.gaps,
        flightChangeAffectedTasks: s.tasks.filter((t) => t.flightId === change.flightId).length,
        flightChangeReopenedTasks: reopened.size
      },
      verification: {
        loginVerified: true,
        perRequestIdentityVerified: true,
        postCommitResultVerified: true,
        reopenPersistedRevisionsVerified: true,
        committedDispatchesIncludingWarmup: runs + 2,
        committedFlightChangesIncludingWarmup: runs + 2,
        checkedVersions: [assignVersion, changeVersion]
      },
      measures,
      acceptance: '机场席位并发、网络、硬件、界面体验和合同时限仍需现场确认并验收。'
    };
  } finally {
    if (server) await stop(server.child);
    if (
      path.dirname(dir) === path.dirname(prefix) &&
      path.basename(dir).startsWith(path.basename(prefix))
    )
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}
async function main(args) {
  const opts = {};
  for (let i = 0; i < args.length; i += 2) {
    if (
      !['--tasks', '--staff', '--runs', '--out'].includes(args[i]) ||
      !args[i + 1] ||
      Object.hasOwn(opts, args[i])
    )
      throw Error(
        '用法：node operations/http-performance.cjs [--tasks 数量] [--staff 人数] [--runs 次数] [--out 新报告路径]'
      );
    opts[args[i]] = args[i + 1];
  }
  if (opts['--out'] && fs.existsSync(opts['--out'])) throw Error('报告已存在，请指定新路径');
  const r = await benchmark(
    Number(opts['--tasks'] ?? 120),
    Number(opts['--staff'] ?? 48),
    Number(opts['--runs'] ?? 20)
  );
  const contents = JSON.stringify(r, null, 2) + '\n';
  if (opts['--out']) {
    fs.writeFileSync(opts['--out'], contents, { flag: 'wx', encoding: 'utf8' });
    console.log('HTTP三类重复计时已写入 ' + opts['--out']);
  } else process.stdout.write(contents);
}
if (require.main === module) {
  const childMode = process.argv[2] === '--server' && typeof process.send === 'function';
  (childMode ? runServer(process.argv[3]) : main(process.argv.slice(2))).catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
}
module.exports = { benchmark };
