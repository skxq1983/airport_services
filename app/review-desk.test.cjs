'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { authorize, reports, runReview } = require('./review-desk.cjs');
const { headings } = require('../operations/intake/ledger.cjs');
const { tableRows } = require('../operations/intake/csv.cjs');
const seed = require('./demo.json');
const early = require('../evidence/两班台账核对/交出班-服务导出.json');
const late = require('../evidence/两班台账核对/接续班-服务导出.json');
const fs = require('node:fs');
const path = require('node:path');
function sheet(name) {
  return fs.readFileSync(path.resolve(__dirname, '../evidence/两班台账核对', name), 'utf8');
}
test('资料预检和核账仅向负责人开放', () => {
  authorize({ role: 'supervisor' });
  for (const role of ['dispatcher', 'viewer', 'crew'])
    assert.throws(() => authorize({ role }), { status: 403 });
});
test('班末核账目录只列出冻结标识、范围及统计可用性', () => {
  const list = reports({ reports: [early, late] });
  assert.equal(list.length, 2);
  assert.ok(list.every((x) => x.rowCount > 0 && x.hasParticipantCounts));
  assert.ok(list.every((x) => !Object.hasOwn(x, 'rows')));
  assert.equal(list.find((item) => item.id === late.id).scopeShiftId, late.scopeShiftId);
});
test('从冻结目录和导出文件选择同一结算会给出相同清点模板', () => {
  const state = { reports: [early, late] };
  const byId = runReview(state, { action: 'template', source: { frozenId: early.id } });
  const uploaded = runReview({}, { action: 'template', source: { document: early } });
  assert.deepEqual(byId, uploaded);
  const rows = tableRows(byId.csv, headings, '人工清点');
  assert.equal(rows.length, early.rows.length);
  assert.ok(rows.every((r) => !r.data['正式参与人次'] && !r.data['现场参与人次']));
});
test('不存在的冻结结算或含糊的来源不能生成清点表', () => {
  for (const source of [{ frozenId: '不存在' }, {}, { frozenId: late.id, document: late }]) {
    assert.throws(() => runReview({ reports: [early] }, { action: 'template', source }), {
      status: 422
    });
  }
});
test('核对接续班同一份已填清点表不会改写冻结账', () => {
  const state = structuredClone({ reports: [early, late] });
  const prior = structuredClone(state);
  const view = runReview(state, {
    action: 'compare',
    source: { frozenId: late.id },
    manual: sheet('接续班-人工清点.csv')
  });
  assert.equal(view.result.matched, true);
  assert.equal(view.result.manual.actualParticipantCount, 1);
  assert.deepEqual(state, prior);
});
test('不能混用交出班和接班账，明确给出需要重选的理由', () => {
  assert.throws(
    () =>
      runReview(
        { reports: [early] },
        { action: 'compare', source: { frozenId: early.id }, manual: sheet('接续班-人工清点.csv') }
      ),
    { status: 422 }
  );
});
test('资料预检指出已有单向通行而所需反向缺失，按方向归并', () => {
  const state = structuredClone(seed);
  state.routes = state.routes.filter((r) => !(r.from === 'A01' && r.to === 'B02'));
  const before = structuredClone(state);
  const result = runReview({}, { action: 'readiness', document: state }).result;
  const directed = result.findings.filter((f) => f.category === '缺少所需方向');
  assert.equal(result.structurallyValid, true);
  assert.equal(directed.filter((f) => f.detail.includes('A01 → B02')).length, 1);
  assert.equal(directed.filter((f) => f.detail.includes('B02 → A01')).length, 0);
  assert.deepEqual(state, before);
});
test('资料预检列出文件结构异常，负责人可以重新选件', () => {
  const { result } = runReview({}, { action: 'readiness', document: { tasks: '缺少班次主体' } });
  assert.equal(result.structurallyValid, false);
  assert.ok(result.findings.some((f) => f.level === '错误'));
  assert.throws(() => runReview({}, { action: '发送', document: seed }), { status: 422 });
});
