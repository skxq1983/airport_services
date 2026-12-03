'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const domain = require('./domain.cjs');
const store = require('./storage.cjs');
const { main } = require('./admin.cjs');
const { demoForDay, nextDemoDay } = require('./demo-date.cjs');
const fixture = require('./demo.json');

test('演示运行日按北京时间切日，跨午夜、闰日及带时差日期一起移动', () => {
  assert.equal(nextDemoDay(new Date('2028-02-28T15:59:59Z')), '2028-02-29');
  assert.equal(nextDemoDay(new Date('2028-02-28T16:00:00Z')), '2028-03-01');
  const old = structuredClone(fixture);
  old.flights.push({ ...old.flights[0], id: 'F03', date: '2026-12-03' });
  old.tasks[0].start = '2026-12-02T23:58:00+08:00';
  old.tasks[0].end = '2026-12-03T00:12:00+08:00';
  old.templates[0].validFrom = '2026-12-01';
  old.templates[0].validTo = '2026-12-03T07:00:00.001-04:30';
  old.templates[0].id = '2026-12-01';
  const moved = demoForDay(old, '2028-02-29');
  assert.equal(moved.flights[1].date, '2028-02-29');
  assert.equal(moved.flights[2].date, '2028-03-01');
  assert.equal(moved.tasks[0].start, '2028-02-29T23:58:00+08:00');
  assert.equal(moved.tasks[0].end, '2028-03-01T00:12:00+08:00');
  assert.equal(moved.staff[0].skills[0].from, '2028-02-29T08:00:00+08:00');
  assert.equal(moved.templates[0].validFrom, '2028-02-28');
  assert.equal(moved.templates[0].validTo, '2028-03-01T07:00:00.001-04:30');
  assert.equal(moved.templates[0].id, old.templates[0].id);
  assert.deepEqual(demoForDay(old, '2026-12-02'), old);
  assert.equal(fixture.flights[0].date, '2026-12-02');
});
test('演示初始化次日可派，历史导入与空白初始化不改期', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatch-day-'));
  const previous = process.env.DISPATCH_DATA_DIR;
  let db;
  try {
    process.env.DISPATCH_DATA_DIR = path.join(tmp, 'demo');
    const before = nextDemoDay();
    main(['init', '--user', 'demo-init', '--demo']);
    const after = nextDemoDay();
    db = store.dbOpen(store.configuredDir());
    const start = store.snapshot(db).state;
    assert.ok([before, after].includes(start.flights[0].date));
    const actor = { id: 'demo-init', role: 'supervisor' };
    const assign = { type: 'assign', taskId: 'T01', role: '装卸', staffId: 'P01' };
    assert.equal(
      domain
        .view(start, actor)
        .tasks.find((t) => t.id === 'T01')
        .candidates['装卸'].find((p) => p.staffId === 'P01').eligible,
      true
    );
    const live = domain.apply(start, assign, actor);
    assert.equal(live.tasks[0].assignments[0].staffId, 'P01');
    const past = domain.apply(fixture, { ...assign, at: '2026-12-02T09:10:00+08:00' }, actor);
    store.mutate(db, domain, actor, { id: 'history-sample', version: 0, state: past }, true);
    db.close();
    db = store.dbOpen(store.configuredDir());
    assert.deepEqual(store.snapshot(db, 0).state, start);
    assert.deepEqual(store.snapshot(db).state, past);
    db.close();
    db = null;
    process.env.DISPATCH_DATA_DIR = path.join(tmp, 'blank');
    main(['init', '--user', 'empty-init']);
    db = store.dbOpen(store.configuredDir());
    assert.deepEqual(store.snapshot(db).state, domain.emptyState());
  } finally {
    if (db) db.close();
    if (previous === undefined) delete process.env.DISPATCH_DATA_DIR;
    else process.env.DISPATCH_DATA_DIR = previous;
    if (
      path.dirname(path.resolve(tmp)) === path.resolve(os.tmpdir()) &&
      path.basename(tmp).startsWith('dispatch-day-')
    ) {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
});
