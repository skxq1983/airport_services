'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { createInterface } = require('node:readline');
const { once } = require('node:events');

const appDir = path.resolve(__dirname, '../app');
const fixture = JSON.parse(fs.readFileSync(path.join(appDir, 'demo.json'), 'utf8'));
const workDate = fixture.flights.find((f) => f.id === 'F01').date;
const clock = (hhmm) => workDate + 'T' + hhmm + ':00+08:00';
function cli(env, args, expectFailure = false) {
  const r = spawnSync(process.execPath, [path.join(appDir, 'admin.cjs'), ...args], {
    env,
    cwd: appDir,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30000
  });
  if (r.error) throw new Error('管理程序启动失败');
  if (expectFailure) {
    assert.notEqual(r.status, 0, '应拒绝此维护操作');
    return;
  }
  assert.equal(r.status, 0, '管理操作失败 ' + args[0]);
  return JSON.parse(r.stdout);
}
function makeAccount(env, role, extra = []) {
  const id = 'test-' + role;
  const args = role === 'supervisor' ? ['init', '--demo'] : ['user-add', '--role', role];
  const { secretFile } = cli(env, [...args, '--user', id, ...extra]);
  const saved = fs.readFileSync(secretFile, 'utf8');
  fs.unlinkSync(secretFile);
  const password = /^password=(\S+)$/m.exec(saved)?.[1];
  assert.ok(password, '未读取到一次生成的测试账号口令');
  return { username: id, password };
}
function start(env) {
  const child = spawn(process.execPath, [path.join(appDir, 'server.cjs')], {
    env,
    cwd: appDir,
    stdio: ['ignore', 'pipe', 'ignore'],
    windowsHide: true
  });
  const lines = createInterface({ input: child.stdout });
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      child.kill();
      reject(new Error('服务准备超时'));
    }, 20000);
    function failure() {
      clearTimeout(timeout);
      lines.close();
      reject(new Error('服务启动失败'));
    }
    child.once('error', failure);
    child.once('exit', failure);
    lines.on('line', (line) => {
      let ready;
      try {
        ready = JSON.parse(line);
      } catch {
        return;
      }
      if (ready.status !== 'ready' || !ready.port) return;
      clearTimeout(timeout);
      child.off('exit', failure);
      child.off('error', failure);
      lines.close();
      resolve({ child, origin: 'http://127.0.0.1:' + ready.port });
    });
  });
}
async function stop(server) {
  if (!server || server.child.exitCode !== null || server.child.signalCode !== null) return;
  const stopped = once(server.child, 'exit');
  server.child.kill('SIGTERM');
  const timer = setTimeout(() => server.child.kill('SIGKILL'), 5000);
  try {
    await stopped;
  } finally {
    clearTimeout(timer);
  }
}
async function run(report) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatch-accept-'));
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^(DISPATCH_|NODE_OPTIONS$)/i.test(key)) delete env[key];
  env.DISPATCH_DATA_DIR = path.join(tempDir, 'data');
  env.DISPATCH_HOST = '127.0.0.1';
  env.DISPATCH_PORT = '0';
  const backupFile = path.join(tempDir, 'checkpoint.sqlite');
  const accounts = {},
    cookies = {};
  let service,
    version = 0,
    winningRequest,
    winner,
    other,
    startRequest,
    checkpoint;
  async function check(id, title, fn) {
    const row = { id, title, result: '未通过' };
    report.checks.push(row);
    row.observed = await fn();
    row.result = '通过';
  }
  async function request(route, role, payload) {
    const headers = {};
    if (role && cookies[role]) headers.cookie = cookies[role];
    if (payload !== undefined) headers['Content-Type'] = 'application/json';
    const result = await fetch(service.origin + route, {
      method: payload === undefined ? 'GET' : 'POST',
      headers,
      body: payload === undefined ? undefined : JSON.stringify(payload),
      signal: AbortSignal.timeout(10000)
    });
    return {
      status: result.status,
      data: await result.json(),
      cookie: result.headers.get('set-cookie')?.split(';')[0]
    };
  }
  async function login(role) {
    const r = await request('/api/login', null, accounts[role]);
    assert.equal(r.status, 200, '登录失败');
    assert.equal(r.data.actor.role, role);
    assert.ok(r.cookie, '未建立会话');
    cookies[role] = r.cookie;
  }
  async function read(role, historical) {
    const r = await request(
      '/api/state' + (historical === undefined ? '' : '?version=' + historical),
      role
    );
    assert.equal(r.status, 200);
    return r.data;
  }
  async function commit(id, role, command) {
    const payload = { id, version, command };
    const r = await request('/api/commands', role, payload);
    assert.equal(r.status, 200, '业务操作未通过 ' + id + ' ' + (r.data.code || ''));
    assert.equal(r.data.replayed, false);
    assert.equal(r.data.version, version + 1);
    version = r.data.version;
    return payload;
  }
  function task(state) {
    return state.view.tasks.find((t) => t.id === 'T01');
  }
  const assign = (staffId) => ({
    type: 'assign',
    taskId: 'T01',
    role: '装卸',
    staffId,
    at: clock('09:00')
  });
  const progress = (action, staffId, at) => ({
    type: 'progress',
    taskId: 'T01',
    action,
    staffId,
    at: clock(at)
  });
  try {
    await check('E01', '独立初始化及真实账号登录', async () => {
      for (const role of ['supervisor', 'dispatcher', 'crew', 'viewer']) {
        accounts[role] = makeAccount(env, role, role === 'crew' ? ['--staff', 'P01'] : []);
      }
      service = await start(env);
      assert.equal((await request('/api/health')).data.status, 'ok');
      assert.equal((await request('/api/state')).status, 401);
      for (const role of Object.keys(accounts)) await login(role);
      assert.equal((await read('supervisor')).version, 0);
      return '匿名读取被拒绝，四类账号均成功登录，演示班次为版本0';
    });
    await check('E02', '只读权限、主管导入与错误回滚', async () => {
      const req = { id: 'fixture-import', version, state: fixture };
      assert.equal(
        (
          await request('/api/commands', 'viewer', {
            id: 'early-assign',
            version,
            command: assign('P01')
          })
        ).status,
        403
      );
      assert.equal((await request('/api/import', 'dispatcher', req)).status, 403);
      const invalid = await request('/api/import', 'supervisor', {
        ...req,
        id: 'invalid-import',
        state: { ...fixture, tasks: [{}] }
      });
      assert.equal(invalid.status, 422);
      assert.equal((await read('supervisor')).version, 0);
      const imported = await request('/api/import', 'supervisor', req);
      assert.equal(imported.status, 200);
      version = imported.data.version;
      assert.equal(version, 1);
      return '只读派工和调度导入均返回403，无效数据未推进版本，主管成功导入版本1';
    });
    await check('E03', '两个调度会话同时确认同一名额', async () => {
      const roles = ['dispatcher', 'supervisor'];
      const proposals = roles.map((role) => ({
        id: 'race-' + role,
        version,
        command: assign('P01')
      }));
      const responses = await Promise.all(
        proposals.map((p, i) => request('/api/commands', roles[i], p))
      );
      assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409]);
      const winning = responses.findIndex((r) => r.status === 200);
      assert.equal(responses[1 - winning].data.code, 'STALE');
      winningRequest = proposals[winning];
      winner = roles[winning];
      other = roles[1 - winning];
      version = responses[winning].data.version;
      assert.equal(version, 2);
      assert.equal(task(await read('dispatcher')).assignments.length, 1);
      return '两个会话各提交一次，仅一笔生效，另一笔收到版本冲突';
    });
    await check('E04', '断线重送与不可复用的操作流水', async () => {
      const repeated = await request('/api/commands', winner, winningRequest);
      assert.deepEqual(repeated.data, { version, replayed: true });
      assert.equal((await request('/api/commands', other, winningRequest)).data.code, 'ID_REUSED');
      assert.equal(
        (await request('/api/commands', winner, { ...winningRequest, command: assign('P02') })).data
          .code,
        'ID_REUSED'
      );
      assert.equal(task(await read('viewer', 1)).assignments.length, 0);
      const audit = (await request('/api/audit', 'viewer')).data.entries;
      assert.equal(audit.filter((r) => r.type === 'assign').length, 1);
      return '同人同内容重试返回原版本，更换操作者或内容被拒，派工审计只有一笔';
    });
    await check('E05', '现场账号读取边界与代报限制', async () => {
      const own = await read('crew');
      assert.deepEqual(
        own.view.tasks.map((t) => t.id),
        ['T01']
      );
      assert.deepEqual(
        own.view.staff.map((s) => s.id),
        ['P01']
      );
      assert.equal((await request('/api/state?version=0', 'crew')).status, 403);
      assert.equal((await request('/api/audit', 'crew')).status, 403);
      assert.equal(
        (
          await request('/api/commands', 'crew', {
            id: 'invalid-role',
            version,
            command: assign('P02')
          })
        ).status,
        403
      );
      const wrong = await request('/api/commands', 'crew', {
        id: 'invalid-report',
        version,
        command: progress('ack', 'P03', '09:05')
      });
      assert.equal(wrong.status, 403);
      return '授权人员仅见自己的作业及人员记录，无法查全班历史、代派或为他人反馈';
    });
    await check('E06', '调度定派与现场开工条件', async () => {
      await commit('assign-second', 'dispatcher', assign('P02'));
      await commit('worker-ack', 'crew', progress('ack', 'P01', '09:05'));
      await commit('worker-arrival', 'crew', progress('arrive', 'P01', '09:58'));
      const early = await request('/api/commands', 'crew', {
        id: 'early-start',
        version,
        command: progress('start', 'P01', '10:00')
      });
      assert.equal(early.status, 422);
      await commit('second-arrival', 'dispatcher', progress('arrive', 'P02', '09:59'));
      startRequest = await commit('worker-start', 'crew', progress('start', 'P01', '10:00'));
      assert.equal(task(await read('supervisor')).status, 'running');
      return '首人到场时开工被拒，第二人到场后成功开工';
    });
    await check('E07', '营业中备份及备份后继续办理', async () => {
      checkpoint = version;
      const saved = cli(env, ['backup', '--file', backupFile]);
      assert.equal(saved.version, checkpoint);
      const verified = cli(env, ['verify', '--file', backupFile]);
      assert.equal(verified.version, checkpoint);
      assert.equal(verified.users, 4);
      cli(env, ['restore', '--file', backupFile], true);
      await commit('worker-finish', 'crew', progress('finish', 'P01', '10:25'));
      assert.equal(task(await read('dispatcher')).status, 'done');
      return '备份校验通过，运行中恢复被拒，服务随后成功登记完工';
    });
    await check('E08', '服务进程重启与会话失效', async () => {
      await stop(service);
      service = await start(env);
      assert.equal((await request('/api/state', 'dispatcher')).status, 401);
      await login('dispatcher');
      const restored = await read('dispatcher');
      assert.equal(restored.version, version);
      assert.equal(task(restored).status, 'done');
      return '重启后须重新登录，最新完工状态与版本保持一致';
    });
    await check('E09', '损坏备份拒绝、停服恢复及回退副本', async () => {
      await stop(service);
      service = null;
      const broken = path.join(tempDir, 'incomplete.sqlite');
      fs.writeFileSync(broken, fs.readFileSync(backupFile).subarray(0, 512));
      cli(env, ['verify', '--file', broken], true);
      cli(env, ['restore', '--file', broken], true);
      const restored = cli(env, ['restore', '--file', backupFile]);
      assert.equal(restored.version, checkpoint);
      assert.ok(restored.previous);
      assert.equal(cli(env, ['verify', '--file', restored.previous]).version, version);
      version = restored.version;
      return '截断副本无法通过校验和恢复；恢复至开工版本，恢复前的完工版本另有可校验副本';
    });
    await check('E10', '恢复后续办及追溯', async () => {
      service = await start(env);
      await login('supervisor');
      await login('crew');
      assert.equal(task(await read('supervisor')).status, 'running');
      const replay = await request('/api/commands', 'crew', startRequest);
      assert.deepEqual(replay.data, { version: checkpoint, replayed: true });
      await commit('resumed-finish', 'crew', progress('finish', 'P01', '10:25'));
      const result = await read('supervisor');
      assert.equal(task(result).status, 'done');
      const log = (await request('/api/audit', 'supervisor')).data.entries;
      assert.ok(log.some((r) => r.type === 'restore' && r.version === checkpoint));
      assert.equal(task(await read('supervisor', checkpoint)).status, 'running');
      return '原开工流水可重送，恢复操作可审计，班组可重新办结且能够回看开工快照';
    });
  } finally {
    await stop(service);
    const resolved = path.resolve(tempDir);
    if (
      path.dirname(resolved) === path.resolve(os.tmpdir()) &&
      path.basename(resolved).startsWith('dispatch-accept-')
    ) {
      fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
}
async function main(args) {
  if (args.length && !(args.length === 2 && args[0] === '--out'))
    throw new Error('用法：node operations/acceptance.cjs [--out 新报告.json]');
  const target = args[1] && path.resolve(args[1]);
  if (target && fs.existsSync(target)) throw new Error('报告目标已存在，请选用新路径');
  const report = {
    name: '机场保障调度交付软件端到端验收',
    runtime: process.version,
    startedAt: new Date().toISOString(),
    data: '匿名演示数据',
    checks: []
  };
  try {
    await run(report);
    report.result = '通过';
  } catch (e) {
    report.result = '未通过';
    report.fault = e.message;
    process.exitCode = 1;
  }
  report.finishedAt = new Date().toISOString();
  const json = JSON.stringify(report, null, 2) + '\n';
  if (target) fs.writeFileSync(target, json, { flag: 'wx', encoding: 'utf8' });
  process.stdout.write(json);
}
if (require.main === module)
  main(process.argv.slice(2)).catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
