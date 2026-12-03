'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash, randomBytes } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const domain = require('./domain.cjs');
const store = require('./storage.cjs');
const { stateWithAppointments } = require('./assignment-scenarios.cjs');
const { reviewChange } = require('../operations/intake/change-review.cjs');

const lead = { id: '验收主管', role: 'supervisor' };
const at = (hm) => '2026-12-02T' + hm + ':00+08:00';
const clone = structuredClone;

function event(state, command, hour = '08:15') {
  return domain.apply(state, { ...command, at: at(hour) }, lead);
}

function twoSeats() {
  let state = stateWithAppointments();
  state.tasks[0].end = at('09:40');
  for (const taskId of ['T03', 'T01']) {
    state = event(state, { type: 'assign', taskId, staffId: 'P01', role: '装卸' });
  }
  return state;
}

function leg(state, from, to) {
  return state.routes.find((row) => row.from === from && row.to === to);
}

test('同一班次重复预演无差异；资料表行序、资格行序和对象属性排序不构成业务修订', () => {
  const before = twoSeats();
  const after = clone(before);
  after.tasks.reverse();
  after.staff.reverse();
  after.routes.reverse();
  after.flights.reverse();
  for (const person of after.staff) person.skills.reverse();
  const frozen = JSON.stringify(before);
  const result = reviewChange(before, after);
  assert.equal(result.退出码, 0);
  assert.equal(result.汇总.待核分工, 0);
  assert.deepEqual(result.待人工核对, { 作业: [], 人员: [] });
  assert.equal(JSON.stringify(before), frozen);
  assert.deepEqual(reviewChange(before, after), result);
});

test('删除两项原分工后上调单向转场时间，预演识别相邻旧席位的隐蔽冲突', () => {
  const before = twoSeats();
  const after = clone(before);
  for (const task of after.tasks) task.assignments = [];
  leg(after, 'A01', 'B02').minutes = 20;
  const frozen = JSON.stringify(after);
  const result = reviewChange(before, after);
  assert.equal(result.退出码, 2);
  assert.equal(result.拟导入校验.通过, true);
  assert.deepEqual(
    result.资料逐项差异.方向通行.map((row) => row.标识),
    ['A01 → B02']
  );
  const captured = result.已确认分工对照.find((row) => row.作业 === 'T01');
  assert.equal(captured.仅按拟提交名册.结论, '可派');
  assert.equal(captured.仅按拟提交名册.去程余量分钟, null);
  assert.equal(captured.保留原占用再核.结论, '不可派');
  assert.equal(captured.保留原占用再核.去程余量分钟, -5);
  assert.match(captured.保留原占用再核.原因.join(''), /T03.+不足5分钟/);
  assert.deepEqual(
    result.待人工核对.人员.map((x) => x.标识),
    ['P01']
  );
  assert.deepEqual(
    result.待人工核对.作业.map((x) => x.标识),
    ['T01', 'T03']
  );
  assert.equal(JSON.stringify(after), frozen);
});

test('拟保留不合格席位时报告实际导入拒绝以及全部相关的岗位，并保留其他可执行席位', () => {
  const before = twoSeats(),
    after = clone(before);
  after.staff[0].skills[0].to = at('09:40');
  const result = reviewChange(before, after);
  assert.equal(result.退出码, 1);
  assert.match(result.拟导入校验.原因, /导入派工不可执行 T03/);
  assert.deepEqual(
    result.资料逐项差异.人员及岗位资格.map((x) => x.标识),
    ['P01']
  );
  assert.equal(result.已确认分工对照.find((x) => x.作业 === 'T03').仅按拟提交名册.结论, '不可派');
  assert.equal(
    result.已确认分工对照.some((x) => x.作业 === 'T01'),
    false
  );
});

test('新增和移除的航段、人员、资格、岗位和有向路线独立列出', () => {
  const before = stateWithAppointments(),
    after = clone(before);
  after.tasks = [after.tasks[0]];
  after.flights = [after.flights[0]];
  after.tasks[0].needs = { 装卸: 2, 监装: 1 };
  after.staff.splice(2, 1);
  after.staff[0].skills.push({ role: '监装', from: at('08:00'), to: at('12:00') });
  after.routes = after.routes.filter((r) => !(r.from === 'B02' && r.to === 'A01'));
  after.routes.push({ from: 'C03', to: 'A01', minutes: 6 });
  const report = reviewChange(before, after);
  assert.equal(report.退出码, 2);
  assert.equal(report.资料逐项差异.航段[0].变化, '移除');
  assert.equal(report.资料逐项差异.保障作业.find((x) => x.标识 === 'T01').明细[0].项目, '岗位名额');
  assert.deepEqual(
    report.资料逐项差异.方向通行.map((x) => [x.标识, x.变化]),
    [
      ['B02 → A01', '移除'],
      ['C03 → A01', '新增']
    ]
  );
  assert.deepEqual(
    report.待人工核对.人员.map((x) => x.标识),
    ['P01', 'P03']
  );
});

test('拟改现场事实、抹去冻结账和操作历史，即使新资料本身可导入也明确告警', () => {
  let before = stateWithAppointments();
  before = event(before, { type: 'assign', staffId: 'P01', taskId: 'T01', role: '装卸' });
  for (const [action, hhmm] of [
    ['arrive', '09:18'],
    ['start', '09:20'],
    ['finish', '09:42']
  ]) {
    before = event(before, { type: 'progress', action, taskId: 'T01', staffId: 'P01' }, hhmm);
  }
  before = event(before, { type: 'closeShift', shiftId: '初结' }, '10:40');
  const after = stateWithAppointments();
  const result = reviewChange(before, after);
  assert.equal(result.拟导入校验.通过, true);
  assert.equal(result.退出码, 2);
  const risk = result.现场事实和交接风险.find((x) => x.作业 === 'T01');
  assert.equal(risk.原阶段, '已完成');
  assert.equal(risk.拟列阶段, '待开工');
  assert.ok(risk.明细.some((x) => x.字段 === 'actualEnd' && x.原资料 === at('09:42')));
  assert.equal(result.冻结账风险[0].结算, '初结');
  assert.ok(
    result.冻结账风险[0].逐项去向差异.some((x) => x.作业 === 'T01' && x.原去向 === '已完工')
  );
  assert.equal(result.业务历史差异.相同前缀条数, 0);
  assert.ok(result.业务历史差异.原记录数 > 0);
});

test('冻结报告合计未变但负责人改写，以及仅现场知悉时刻丢失均有独立记录', () => {
  let before = twoSeats();
  before = event(
    before,
    { type: 'progress', action: 'ack', taskId: 'T01', staffId: 'P01' },
    '08:35'
  );
  before = event(before, { type: 'closeShift', shiftId: '当班快照' }, '08:40');
  const after = clone(before);
  after.reports[0].rows[0].owner = '另一负责人';
  delete after.tasks[0].assignments[0].ackAt;
  const result = reviewChange(before, after);
  assert.equal(result.拟导入校验.通过, true);
  assert.equal(result.冻结账风险[0].逐项去向差异.length, 1);
  assert.ok(result.现场事实和交接风险.some((r) => r.作业 === 'T01'));
  assert.ok(result.已确认分工对照.some((r) => r.作业 === 'T01'));
});

test('换入新人员后的满员岗位分别列原人、新人和名额占满原因', () => {
  const before = twoSeats();
  const after = event(
    before,
    {
      type: 'assign',
      taskId: 'T03',
      role: '装卸',
      staffId: 'P02',
      replaceStaffId: 'P01',
      reason: '现场双方已确认调整'
    },
    '08:30'
  );
  const result = reviewChange(before, after);
  const prior = result.已确认分工对照.find((row) => row.作业 === 'T03' && row.人员 === 'P01');
  const current = result.已确认分工对照.find((row) => row.作业 === 'T03' && row.人员 === 'P02');
  assert.equal(prior.拟岗位人数, 1);
  assert.equal(prior.拟岗位已列人数, 1);
  assert.match(prior.需确认.join('；'), /由其他人员占满/);
  assert.equal(current.原确认, null);
  assert.equal(current.拟确认.staffId, 'P02');
  assert.equal(result.退出码, 2);
});

test('相互矛盾的资料引用在预演前拦下，不显示可以提交', () => {
  const before = twoSeats(),
    after = clone(before);
  after.tasks[0].flightId = '不存在的航段';
  const result = reviewChange(before, after);
  assert.equal(result.退出码, 1);
  assert.equal(result.拟导入校验.可以分析, false);
  assert.match(result.拟导入校验.原因, /航段不存在/);
  assert.equal(result.已确认分工对照, undefined);
});

test('从已验证备份只读提取原始已派班次，命令不覆盖原文件，并可返回预演差异码', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatch-review-'));
  const run = (...args) =>
    spawnSync(
      process.execPath,
      [path.resolve(__dirname, '../operations/site-input.cjs'), ...args],
      { encoding: 'utf8' }
    );
  const baseline = path.join(dir, '旧班次.json');
  const next = path.join(dir, '拟提交.json');
  const archive = path.join(dir, '原件.sqlite');
  const diff = path.join(dir, '预演.json');
  try {
    const old = twoSeats();
    const db = store.dbOpen(dir, true);
    try {
      store.transaction(db, () => {
        store.initial(db, old, domain);
        store.makeAccount(db, 'test-lead', 'supervisor', '', '', randomBytes(24).toString('hex'));
      });
      store.backup(db, archive, domain);
    } finally {
      db.close();
    }
    const digest = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    const oldHash = digest(archive);
    const extracted = run('baseline', '--backup', archive, '--out', baseline);
    assert.equal(extracted.status, 0, extracted.stderr);
    assert.equal(JSON.parse(extracted.stdout).已提取备份版本, 0);
    assert.deepEqual(JSON.parse(fs.readFileSync(baseline, 'utf8')), old);
    assert.equal(digest(archive), oldHash);
    const same = run('diff', '--before', baseline, '--after', baseline);
    assert.equal(same.status, 0, same.stderr);
    const proposed = clone(old);
    proposed.tasks[0].owner = '下一班调度';
    fs.writeFileSync(next, JSON.stringify(proposed));
    const originalHash = digest(baseline),
      submittedHash = digest(next);
    const review = run('diff', '--before', baseline, '--after', next, '--out', diff);
    assert.equal(review.status, 2);
    const outcome = JSON.parse(fs.readFileSync(diff, 'utf8'));
    assert.equal(outcome.资料逐项差异.保障作业[0].明细[0].拟提交, '下一班调度');
    const overwrite = run('diff', '--before', baseline, '--after', next, '--out', baseline);
    assert.equal(overwrite.status, 1);
    assert.equal(digest(baseline), originalHash);
    assert.equal(digest(next), submittedHash);
    assert.equal(digest(archive), oldHash);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
