'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const domain = require('./domain.cjs');
const store = require('./storage.cjs');
const { boot } = require('./server.cjs');
const { stateWithAppointments } = require('./assignment-scenarios.cjs');

const time = (hhmm) => '2026-12-02T' + hhmm + ':00+08:00';

async function close(server) {
  if (!server.listening) return;
  await new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
    server.closeIdleConnections();
  });
}

function newDirectory() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dispatch-assignment-'));
}

function createDatabase(dir, state, recorded = false) {
  const db = store.dbOpen(dir, true);
  const password = crypto.randomBytes(24).toString('base64url');
  try {
    store.transaction(db, () => {
      // The archived fixture stands for a snapshot already validated and
      // committed by the prior release, before separate limit states existed.
      const initialization = recorded
        ? { validate: (input) => domain.validate(input, { recorded: true }) }
        : domain;
      store.initial(db, state, initialization);
      store.makeAccount(db, 'test-chief', 'supervisor', '', '', password);
    });
  } finally {
    db.close();
  }
  return password;
}

async function connect(dir, password) {
  const server = boot({ dir, host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  let cookie;
  async function request(endpoint, data) {
    const headers = { 'Content-Type': 'application/json' };
    if (cookie) headers.cookie = cookie;
    const response = await fetch(origin + endpoint, {
      method: data === undefined ? 'GET' : 'POST',
      headers,
      body: data === undefined ? undefined : JSON.stringify(data)
    });
    return { response, data: await response.json() };
  }
  try {
    const login = await request('/api/login', { username: 'test-chief', password });
    assert.equal(login.response.status, 200);
    cookie = login.response.headers.get('set-cookie').split(';')[0];
  } catch (error) {
    await close(server);
    throw error;
  }
  async function state(version) {
    const suffix = version === undefined ? '' : '?version=' + version;
    const outcome = await request('/api/state' + suffix);
    assert.equal(outcome.response.status, 200);
    return outcome.data;
  }
  async function command(id, version, operation) {
    return request('/api/commands', {
      id,
      version,
      command: { at: time('08:15'), ...operation }
    });
  }
  return { server, request, state, command };
}

function task(snapshot, id) {
  const row = snapshot.view.tasks.find((item) => item.id === id);
  assert.ok(row);
  return row;
}

function seat(taskId, staffId = 'P01') {
  return { type: 'assign', taskId, staffId, role: '装卸' };
}

test('真实服务在插单拒绝、重试、勘误确认及重新启动后均保持原分工', async () => {
  const dir = newDirectory();
  let client;
  try {
    const password = createDatabase(dir, stateWithAppointments());
    client = await connect(dir, password);
    const old = await client.command('fixed-next-job', 0, seat('T03'));
    assert.equal(old.response.status, 200);
    assert.deepEqual(old.data, { version: 1, replayed: false });
    const reserved = await client.state();
    const protectedSeat = task(reserved, 'T03').assignments;
    const prospective = task(reserved, 'T01').candidates.装卸.find((x) => x.staffId === 'P01');
    assert.equal(prospective.travel.outbound.slackMinutes, -5);
    const audit = await client.request('/api/audit');
    for (let attempt = 0; attempt < 2; attempt++) {
      const rejected = await client.command('insert-after-fix', 1, seat('T01'));
      assert.equal(rejected.response.status, 422);
      assert.equal(rejected.data.code, 'RULE_REJECTED');
      assert.match(rejected.data.error, /T03.+不足5分钟/);
    }
    const unchanged = await client.state();
    assert.equal(unchanged.version, 1);
    assert.deepEqual(task(unchanged, 'T03').assignments, protectedSeat);
    assert.deepEqual(task(unchanged, 'T01').assignments, []);
    assert.deepEqual(unchanged.view.history, reserved.view.history);
    assert.deepEqual((await client.request('/api/audit')).data, audit.data);
    const corrected = await client.command('confirm-new-duration', 1, {
      type: 'reviseTask',
      taskId: 'T01',
      changes: { end: time('09:40') },
      reason: '现场已确认实际需要时长'
    });
    assert.equal(corrected.response.status, 200);
    const confirmed = await client.command('insert-after-fix', 2, seat('T01'));
    assert.equal(confirmed.response.status, 200);
    assert.deepEqual(confirmed.data, { version: 3, replayed: false });
    await close(client.server);
    client = await connect(dir, password);
    const after = await client.state();
    assert.equal(after.version, 3);
    assert.deepEqual(task(after, 'T03').assignments, protectedSeat);
    assert.deepEqual(
      task(after, 'T01').assignments.map((x) => x.staffId),
      ['P01']
    );
    const previous = await client.state(1);
    assert.deepEqual(task(previous, 'T01').assignments, []);
    assert.deepEqual(task(previous, 'T03').assignments, protectedSeat);
    const replay = await client.command('insert-after-fix', 2, seat('T01'));
    assert.deepEqual(replay.data, { version: 3, replayed: true });
  } finally {
    if (client) await close(client.server);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('历史缺时限分工可以备份恢复；新导入、新换派和岗位核实分别办理', async () => {
  const dir = newDirectory();
  const recovered = path.join(dir, 'recovered');
  let client;
  try {
    const oldState = domain.apply(
      stateWithAppointments(),
      {
        ...seat('T03'),
        at: time('08:10')
      },
      { id: '往班调度', role: 'dispatcher' }
    );
    const previousTask = oldState.tasks.find((item) => item.id === 'T03');
    delete previousTask.latestArrival;
    delete previousTask.missingLimitPolicy;
    const password = createDatabase(dir, oldState, true);
    const db = store.dbOpen(dir);
    const archive = path.join(dir, 'recorded.sqlite');
    try {
      assert.equal(store.backup(db, archive, domain).version, 0);
    } finally {
      db.close();
    }
    assert.equal(store.inspect(archive, domain).version, 0);
    const releaseMaintenance = store.lease(recovered, 'maintenance');
    try {
      assert.equal(store.restore(recovered, archive, domain).version, 0);
    } finally {
      releaseMaintenance();
    }
    client = await connect(recovered, password);
    const historic = await client.state();
    assert.deepEqual(task(historic, 'T03').assignments, previousTask.assignments);
    assert.equal(task(historic, 'T03').timeLimits.arrival.state, 'unknown');
    const blockedImport = await client.request('/api/import', {
      id: 'new-unverified-import',
      version: 0,
      state: oldState
    });
    assert.equal(blockedImport.response.status, 422);
    assert.equal(blockedImport.data.code, 'INVALID_STATE');
    const replacement = { ...seat('T03', 'P02'), replaceStaffId: 'P01', reason: '请求换班' };
    const refused = await client.command('new-replacement', 0, replacement);
    assert.equal(refused.response.status, 422);
    assert.match(refused.data.error, /时限待核/);
    const confirm = await client.command('review-missing-limits', 0, {
      type: 'reviseTask',
      taskId: 'T03',
      changes: {
        latestArrival: time('09:55'),
        missingLimitPolicy: { completion: 'notApplicable' },
        needs: { 装卸: 2 }
      },
      reason: '当班负责人核实岗位数及两个时限'
    });
    assert.equal(confirm.response.status, 200);
    const now = await client.state();
    assert.equal(now.version, 1);
    assert.deepEqual(task(now, 'T03').assignments, previousTask.assignments);
    assert.deepEqual(task(now, 'T03').gaps, { 装卸: 1 });
    assert.equal(task(now, 'T03').timeLimits.completion.state, 'notApplicable');
    const fill = await client.command('fill-added-seat', 1, seat('T03', 'P02'));
    assert.equal(fill.response.status, 200);
    assert.deepEqual(task(await client.state(), 'T03').gaps, { 装卸: 0 });
    const historicalAgain = await client.state(0);
    assert.equal(task(historicalAgain, 'T03').timeLimits.arrival.state, 'unknown');
    assert.deepEqual(task(historicalAgain, 'T03').assignments, previousTask.assignments);
  } finally {
    if (client) await close(client.server);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
