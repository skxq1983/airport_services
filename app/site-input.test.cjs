'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { tableRows, encodeCsv, parseCsv, readText } = require('../operations/intake/csv.cjs');
const { tables, sampleRows } = require('../operations/intake/tables.cjs');
const { buildState, readDirectory } = require('../operations/intake/convert.cjs');
const { checkReport, headings, skeleton, compare } = require('../operations/intake/ledger.cjs');
const { measure } = require('../operations/source-metrics.cjs');
const seed = require('./demo.json');

function intake() {
  const values = sampleRows(seed);
  return Object.fromEntries(
    Object.entries(tables).map(([key, def]) => [
      key,
      tableRows(encodeCsv(def.headers, values[key]), def.headers, def.file)
    ])
  );
}

test('交接表支持带 BOM、换序、引号和换行的业务数据', () => {
  const mark = 'B区,临机位\n"客梯"';
  const encoded = encodeCsv(['地点', '岗位'], [[mark, '引导']]);
  const rows = tableRows(encoded, ['岗位', '地点'], '地点');
  assert.equal(rows[0].data['地点'], mark);
  assert.equal(rows[0].data['岗位'], '引导');
});
test('提交表出现截断或表头变形时指出错误', () => {
  assert.throws(() => parseCsv('地点\n"未完成'), /引号/);
  assert.throws(() => tableRows('地点,地点\na,b', ['地点', '岗位'], '资料'), /重复/);
  assert.throws(() => tableRows('地点,状态\na,b', ['地点', '岗位'], '资料'), /岗位/);
  assert.throws(() => tableRows('地点,岗位\nA', ['地点', '岗位'], '资料'), /列数/);
});
test('十张交接表的基本资料可重新建立未派工班次', () => {
  const result = buildState(intake());
  assert.equal(result.flights.length, seed.flights.length);
  assert.equal(result.staff.length, seed.staff.length);
  assert.deepEqual(
    result.tasks.map((t) => ({ ...t.needs })),
    seed.tasks.map((t) => t.needs)
  );
  assert.deepEqual(
    result.tasks.map((t) => t.status),
    seed.tasks.map(() => 'planned')
  );
});
test('共用航段可追溯至同一项作业，不能重复或指向自身', () => {
  const rows = intake();
  const first = rows.tasks[0].data;
  const target = rows.flights.map((x) => x.data['航段编号']).find((id) => id !== first['航段编号']);
  rows.shared = [
    { file: '共用航段', line: 2, data: { 作业编号: first['作业编号'], 共用航段编号: target } }
  ];
  assert.deepEqual(buildState(rows).tasks[0].linkedFlightIds, [target]);
  rows.shared.push(rows.shared[0]);
  assert.throws(() => buildState(rows), /重复/);
  rows.shared.pop();
  rows.shared[0].data['共用航段编号'] = first['航段编号'];
  assert.throws(() => buildState(rows), /主航段/);
});
test('拒收重复方向转场、人员不存在的资质、无时区的作业', () => {
  const routes = intake();
  routes.routes.push(routes.routes[0]);
  assert.throws(() => buildState(routes), /方向路线/);
  const skills = intake();
  skills.skills[0].data['人员编号'] = '未知人员';
  assert.throws(() => buildState(skills), /人员/);
  const tasks = intake();
  tasks.tasks[0].data['计划开始'] = '2026-08-01T09:15:00';
  assert.throws(() => buildState(tasks), /时区/);
});
test('遗漏整张交接表和非法 UTF-8 文件都明确报错', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatch-intake-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.throws(() => readDirectory(dir), /航段/);
  const filename = path.join(dir, 'bad.csv');
  fs.writeFileSync(filename, Buffer.from([0xff, 0xfd]));
  assert.throws(() => readText(filename));
});
function ledger() {
  const asOf = '2026-08-01T16:00:00+08:00';
  return {
    id: '白班-01',
    scopeShiftId: '白班',
    asOf,
    rows: [
      {
        id: 'W01',
        flightId: 'F01',
        status: 'running',
        participantCount: 2,
        actualParticipantCount: 1,
        gaps: { 驾驶: 1 },
        owner: '值班长',
        nextAction: '询问替班人',
        nextDueAt: '2026-08-01T16:30:00+08:00'
      }
    ],
    summary: {
      total: 1,
      done: 0,
      cancelled: 0,
      open: 1,
      participantCount: 2,
      actualParticipantCount: 1,
      gaps: 1
    }
  };
}
function manual(r, overrides = {}) {
  const fields = [
    '白班',
    r.id,
    r.asOf,
    'W01',
    'F01',
    '尚未结束',
    2,
    1,
    1,
    '值班长',
    '询问替班人',
    '2026-08-01T08:30:00Z'
  ];
  return encodeCsv(headings, [headings.map((h, i) => overrides[h] ?? fields[i])]);
}
test('人工清点模板保留身份字段，将独立清点的结果留空', () => {
  const r = ledger();
  const row = tableRows(skeleton(r), headings, '清点')[0].data;
  assert.equal(row['作业编号'], 'W01');
  assert.equal(row['正式参与人次'], '');
  assert.equal(row['现场参与人次'], '');
  assert.throws(() => compare(r, skeleton(r)), /归类/);
});
test('逐项核对人数、缺额、同一时刻的两种时区表示', () => {
  const r = ledger();
  assert.equal(compare(r, manual(r)).matched, true);
  const diff = compare(r, manual(r, { 正式参与人次: 1, 未补名额: 0, 下一动作: '交班' }));
  assert.deepEqual(
    diff.differences.map((d) => d.field),
    ['正式参与人次', '未补名额', '下一动作']
  );
});
test('两种人次分别核对，现场错填不会掩盖正确的正式人次', () => {
  const report = ledger();
  const result = compare(report, manual(report, { 现场参与人次: 0 }));
  assert.equal(result.matched, false);
  assert.deepEqual(result.differences, [
    { taskId: 'W01', field: '现场参与人次', manual: 0, software: 1 }
  ]);
  assert.equal(result.manual.participantCount, result.software.participantCount);
  assert.equal(result.manual.actualParticipantCount, 0);
  assert.equal(result.software.actualParticipantCount, 1);
  report.summary.actualParticipantCount = 2;
  const summaryError = compare(report, manual(report));
  assert.deepEqual(summaryError.differences, [
    { taskId: null, field: '报告汇总 actualParticipantCount', software: 2, rows: 1 }
  ]);
});
test('旧人工表保留既有数字，缺失现场人次显示未核，避免当作零', () => {
  const report = ledger();
  const current = tableRows(manual(report), headings, '清点')[0].data;
  const old = headings.filter((label) => label !== '现场参与人次');
  const legacy = encodeCsv(
    old.map((label) => (label === '正式参与人次' ? '参与人次' : label)),
    [old.map((label) => current[label])]
  );
  const result = compare(report, legacy);
  assert.equal(result.manual.participantCount, 2);
  assert.equal(result.manual.actualParticipantCount, null);
  assert.equal(result.matched, false);
  assert.deepEqual(result.differences, [
    { taskId: 'W01', field: '现场参与人次', manual: null, software: 1 }
  ]);
  assert.throws(
    () => compare(report, manual(report, { 现场参与人次: '' })),
    /现场参与人次须填写非负整数/
  );
  delete report.rows[0].actualParticipantCount;
  assert.throws(() => checkReport(report), /现场参与人次/);
});
test('人工清点表不可套用其他班次和截止时刻', () => {
  const r = ledger();
  assert.throws(() => compare(r, manual(r, { 班次: '夜班' })), /班次/);
  assert.throws(() => compare(r, manual(r, { 截止时刻: '2026-08-01T09:00:00Z' })), /截止时刻/);
  assert.throws(() => compare(r, manual(r, { 结算标识: '旧结算' })), /结算标识/);
});
test('新旧报告口径、漏行和总数偏差均可识别', () => {
  const r = ledger();
  r.summary.participantCount = 3;
  assert.ok(compare(r, manual(r)).differences.some((d) => d.field === '报告汇总 participantCount'));
  const extra = compare(r, manual(r, { 作业编号: 'W02' }));
  assert.equal(extra.differences.filter((d) => d.field === '清单归属').length, 2);
  delete r.rows[0].participantCount;
  assert.throws(() => checkReport(r), /旧快照/);
});
test('源码计数扣除空行、独立注释及跨行注释', () => {
  const sample = [
    '// 区段',
    '',
    '/* 依据',
    '   文本',
    ' */ const count=2;',
    'return count;',
    ''
  ].join('\n');
  assert.deepEqual(measure(sample, '.cjs'), { physical: 6, nonempty: 5, code: 2 });
});
