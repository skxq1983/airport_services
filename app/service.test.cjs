'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const store = require('./storage.cjs'),
  { boot } = require('./server.cjs'),
  { main } = require('./admin.cjs');

const fixture = {
  emptyState: () => ({ work: [] }),
  validate(s) {
    if (!s || !Array.isArray(s.work) || s.work.some((n) => typeof n !== 'string'))
      throw Error('非法样本');
    return true;
  },
  view(s, actor) {
    return { work: actor.role === 'crew' ? s.work.filter((n) => n === actor.team) : s.work };
  },
  apply(s, c) {
    if (c.type !== 'record') throw Error('非法变更');
    return { work: [...s.work, c.name] };
  }
};
function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatch-service-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const db = store.dbOpen(dir, true);
  store.transaction(db, () => {
    store.initial(db, fixture.emptyState(), fixture);
    for (const [id, role, team] of [
      ['master', 'supervisor', ''],
      ['reader', 'viewer', ''],
      ['agent', 'dispatcher', ''],
      ['crew1', 'crew', 'one']
    ]) {
      store.makeAccount(db, id, role, team, '', 'temporary-' + id);
    }
  });
  db.close();
  return dir;
}
function helpers(port) {
  const url = 'http://127.0.0.1:' + port;
  async function request(route, method = 'GET', payload, cookie, extraHeaders = {}) {
    const headers = { 'Content-Type': 'application/json', ...extraHeaders };
    if (cookie) headers.cookie = cookie;
    const res = await fetch(url + route, {
      method,
      headers,
      body: payload === undefined ? undefined : JSON.stringify(payload)
    });
    return {
      status: res.status,
      data: await res.json(),
      cookie: res.headers.get('set-cookie')?.split(';')[0]
    };
  }
  async function login(id, pw = 'temporary-' + id) {
    const r = await request('/api/login', 'POST', { username: id, password: pw });
    assert.equal(r.status, 200);
    return r.cookie;
  }
  return { request, login };
}
async function start(dir) {
  const s = boot({ dir, host: '127.0.0.1', port: 0, domain: fixture });
  await once(s, 'listening');
  return { s, ...helpers(s.address().port) };
}
async function stop(s) {
  if (!s.listening) return;
  await new Promise((r, j) => {
    s.close((e) => (e ? j(e) : r()));
    s.closeIdleConnections();
  });
}
test('gate, permissions, stale confirmation, repeated operation and historical version', async (t) => {
  const dir = setup(t);
  const { s, request, login } = await start(dir);
  t.after(() => stop(s));
  try {
    assert.equal((await request('/api/state')).status, 401);
    assert.equal((await request('/api/health')).data.status, 'ok');
    const master = await login('master'),
      reader = await login('reader'),
      crew = await login('crew1'),
      agent = await login('agent');
    const first = { id: 'dispatch-one', version: 0, command: { type: 'record', name: 'one' } };
    assert.equal((await request('/api/commands', 'POST', first, reader)).status, 403);
    assert.equal((await request('/api/commands', 'POST', first, crew)).status, 403);
    assert.equal(
      (
        await request(
          '/api/import',
          'POST',
          { id: 'import-one', version: 0, state: { work: [] } },
          agent
        )
      ).status,
      403
    );
    assert.equal(
      (await request('/api/commands', 'POST', first, master, { origin: 'https://other.invalid' }))
        .status,
      403
    );
    const responses = await Promise.all([
      request('/api/commands', 'POST', first, master),
      request(
        '/api/commands',
        'POST',
        { ...first, id: 'dispatch-two', command: { type: 'record', name: 'two' } },
        agent
      )
    ]);
    assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409]);
    const wonFirst = responses[0].status === 200;
    const winner = wonFirst
      ? { who: master, cmd: first }
      : {
          who: agent,
          cmd: { ...first, id: 'dispatch-two', command: { name: 'two', type: 'record' } }
        };
    const replay = await request('/api/commands', 'POST', winner.cmd, winner.who);
    assert.equal(replay.status, 200);
    assert.equal(replay.data.replayed, true);
    assert.equal(replay.data.version, 1);
    assert.equal(
      (
        await request(
          '/api/commands',
          'POST',
          { ...winner.cmd, command: { type: 'record', name: 'different' } },
          winner.who
        )
      ).status,
      409
    );
    assert.deepEqual(
      (await request('/api/state?version=0', 'GET', undefined, master)).data.view.work,
      []
    );
    assert.equal((await request('/api/state?version=0', 'GET', undefined, crew)).status, 403);
    assert.equal((await request('/api/audit', 'GET', undefined, crew)).status, 403);
    const fromCrew = (await request('/api/state', 'GET', undefined, crew)).data;
    assert.deepEqual(fromCrew.view.work, wonFirst ? ['one'] : []);
    assert.equal(fromCrew.actor.team, 'one');
    const records = (await request('/api/audit', 'GET', undefined, master)).data.entries;
    assert.equal(records.filter((e) => e.type === 'record').length, 1);
    assert.equal(
      (
        await request(
          '/api/import',
          'POST',
          { id: 'bad-import', version: 1, state: { work: [55] } },
          master
        )
      ).status,
      422
    );
    assert.equal((await request('/api/state', 'GET', undefined, master)).data.version, 1);
    const db = store.dbOpen(dir);
    try {
      store.transaction(db, () => store.disableAccount(db, 'reader'));
    } finally {
      db.close();
    }
    assert.equal((await request('/api/state', 'GET', undefined, reader)).status, 401);
    assert.equal((await request('/api/logout', 'POST', {}, master)).status, 200);
    assert.equal((await request('/api/state', 'GET', undefined, master)).status, 401);
  } finally {
    await stop(s);
  }
});
test('restart, live verified backup, offline restore and recovery copy', async (t) => {
  const dir = setup(t),
    to = path.join(dir, 'sample.sqlite');
  let node = await start(dir);
  try {
    const cookie = await node.login('master');
    await node.request(
      '/api/commands',
      'POST',
      { id: 'record-aa', version: 0, command: { type: 'record', name: 'one' } },
      cookie
    );
    const readLock = store.lease(dir, 'shared'),
      db = store.dbOpen(dir);
    try {
      assert.equal(store.backup(db, to, fixture).version, 1);
    } finally {
      db.close();
      readLock();
    }
    assert.throws(() => store.lease(dir, 'service'), /停止服务/);
    assert.throws(() => store.lease(dir, 'maintenance'), /停止服务/);
    await node.request(
      '/api/commands',
      'POST',
      { id: 'record-bb', version: 1, command: { type: 'record', name: 'two' } },
      cookie
    );
  } finally {
    await stop(node.s);
  }
  const unlock = store.lease(dir, 'maintenance');
  try {
    const r = store.restore(dir, to, fixture);
    assert.equal(r.version, 1);
    assert.equal(store.inspect(r.previous, fixture).version, 2);
  } finally {
    unlock();
  }
  const clean = path.join(dir, 'new-data-directory'),
    unlockClean = store.lease(clean, 'maintenance');
  try {
    const recovered = store.restore(clean, to, fixture);
    assert.deepEqual(recovered, { version: 1, previous: null });
    const cleanDb = store.dbOpen(clean);
    try {
      assert.deepEqual(store.snapshot(cleanDb).state, { work: ['one'] });
    } finally {
      cleanDb.close();
    }
  } finally {
    unlockClean();
  }
  node = await start(dir);
  try {
    const cookie = await node.login('master');
    const r = await node.request('/api/state', 'GET', undefined, cookie);
    assert.equal(r.data.version, 1);
    assert.deepEqual(r.data.view.work, ['one']);
    assert.equal(
      (
        await node.request(
          '/api/commands',
          'POST',
          { id: 'record-aa', version: 0, command: { type: 'record', name: 'one' } },
          cookie
        )
      ).data.replayed,
      true
    );
    assert.equal(
      (await node.request('/api/audit', 'GET', undefined, cookie)).data.entries.filter(
        (e) => e.type === 'restore'
      ).length,
      1
    );
    const corrupt = path.join(dir, 'invalid.sqlite');
    fs.writeFileSync(corrupt, 'not a backup');
    assert.throws(() => store.inspect(corrupt, fixture));
  } finally {
    await stop(node.s);
  }
});
test('initialization and account lifecycle do not echo or overwrite credentials', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatch-admin-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const old = process.env.DISPATCH_DATA_DIR;
  process.env.DISPATCH_DATA_DIR = dir;
  try {
    const f = path.join(dir, 'admin.secret');
    const r = main(['init', '--user', 'boss', '--secret-file', f], fixture);
    const text = fs.readFileSync(f, 'utf8');
    assert.ok(text.includes('username=boss'));
    assert.ok(!JSON.stringify(r).includes(text.split('password=')[1].trim()));
    assert.throws(() => main(['init', '--user', 'second', '--secret-file', f], fixture));
    assert.throws(() => main(['user-add', '--user', 'worker', '--role', 'crew'], fixture), /绑定/);
    assert.throws(() =>
      main(
        ['user-add', '--user', 'worker', '--role', 'crew', '--team', 'one', '--secret-file', f],
        fixture
      )
    );
    assert.equal(main(['user-list'], fixture).length, 1);
    main(['user-add', '--user', 'worker', '--role', 'crew', '--team', 'one'], fixture);
    main(['user-reset', '--user', 'boss'], fixture);
    assert.throws(() => main(['user-disable', '--user', 'boss'], fixture), /至少一名/);
    assert.equal(main(['user-list'], fixture).length, 2);
  } finally {
    if (old === undefined) delete process.env.DISPATCH_DATA_DIR;
    else process.env.DISPATCH_DATA_DIR = old;
  }
});
