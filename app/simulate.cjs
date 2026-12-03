'use strict';
// Run with node simulate.cjs. Add --out path/to/report.json to create a new file.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { apply, view, validate, emptyState } = require('./domain.cjs');
const demo = require('./demo.json');

const dispatch = { id: '演练调度', role: 'dispatcher' };
const lead = { id: '演练主管', role: 'supervisor' };
const crew = (staffId) => ({ id: '班组-' + staffId, role: 'crew', staffId });
const day = '2026-12-02';
const clock = (hhmm, offset = 0) =>
  new Date(Date.parse(day + 'T' + hhmm + ':00+08:00') + offset * 86400000).toISOString();
const base = () => structuredClone(demo);
const task = (s, id) => s.tasks.find((t) => t.id === id);
const seat = (s, id, role, person) =>
  apply(s, { type: 'assign', taskId: id, role, staffId: person, at: clock('08:10') }, dispatch);
const doAt = (s, cmd, hhmm, actor = dispatch, offset = 0) =>
  apply(s, { ...cmd, at: clock(hhmm, offset) }, actor);
const feedback = (s, id, action, hhmm, staffId) =>
  doAt(s, { type: 'progress', taskId: id, action, staffId }, hhmm, crew(staffId));
const candidate = (s, id, role, staffId) =>
  view(s, dispatch)
    .tasks.find((t) => t.id === id)
    .candidates[role].find((p) => p.staffId === staffId);
function oneTask() {
  const s = base();
  s.tasks = s.tasks.slice(0, 1);
  s.tasks[0].needs = { 装卸: 1 };
  return s;
}
function startOne() {
  let s = oneTask();
  s = seat(s, 'T01', '装卸', 'P01');
  s = feedback(s, 'T01', 'arrive', '09:55', 'P01');
  return feedback(s, 'T01', 'start', '10:00', 'P01');
}
function checkLedger(s) {
  assert.equal(validate(s), true);
  const n = view(s, dispatch).summary;
  assert.equal(n.total, n.done + n.cancelled + n.open);
}
const cases = [
  [
    'S01',
    'FR-01',
    '同号跨日、航段模板与重复通知',
    () => {
      let s = base();
      const f = { ...s.flights[0], id: 'F10', date: '2026-12-03', scheduledAt: clock('10:00', 1) };
      s = doAt(s, { type: 'upsertFlight', flight: f }, '08:10');
      const before = structuredClone(s);
      s = doAt(s, { type: 'upsertFlight', flight: f }, '08:11');
      assert.deepEqual(s, before);
      assert.equal(s.tasks.length, 5);
      assert.equal(s.tasks.filter((t) => t.flightId === 'F10').length, 2);
      checkLedger(s);
      return { flights: s.flights.length, tasks: s.tasks.length, repeatAdded: 0 };
    }
  ],
  [
    'S02',
    'FR-02、FR-07',
    '前序预计完成可备勤，实际完成方开工',
    () => {
      let s = oneTask();
      const t = s.tasks[0];
      t.externalPrerequisites = [
        { name: '机位开放', owner: '场面协调', expectedAt: clock('10:00') }
      ];
      s = seat(s, 'T01', '装卸', 'P01');
      s = feedback(s, 'T01', 'arrive', '09:59', 'P01');
      assert.throws(() => feedback(s, 'T01', 'start', '10:00', 'P01'), /前序/);
      s = doAt(s, { type: 'confirmPrerequisite', taskId: 'T01', name: '机位开放' }, '10:00');
      s = feedback(s, 'T01', 'start', '10:01', 'P01');
      assert.equal(task(s, 'T01').actualStart, clock('10:01'));
      checkLedger(s);
      return { actualStart: task(s, 'T01').actualStart, arrivedBeforeStart: true };
    }
  ],
  [
    'S03',
    'FR-03',
    '资质有效期终点与专项限制',
    () => {
      const s = oneTask(),
        p = s.staff[0],
        t = s.tasks[0];
      p.skills[0].to = t.end;
      assert.equal(candidate(s, t.id, '装卸', p.id).eligible, true);
      t.end = clock('10:26');
      assert.equal(candidate(s, t.id, '装卸', p.id).eligible, false);
      t.end = clock('10:25');
      p.skills[0].flightNumbers = ['其他航班'];
      assert.equal(candidate(s, t.id, '装卸', p.id).eligible, false);
      checkLedger(s);
      return { atExpiry: '通过', oneMinuteBeyond: '拒绝', wrongScope: '拒绝' };
    }
  ],
  [
    'S04',
    'FR-04',
    '有向转场、既有后项与恰好到位',
    () => {
      let s = base();
      const a = task(s, 'T01'),
        b = task(s, 'T03');
      a.needs = { 装卸: 1 };
      b.start = clock('10:38');
      b.end = clock('11:00');
      s = seat(s, b.id, '装卸', 'P01');
      let result = candidate(s, a.id, '装卸', 'P01');
      assert.equal(result.eligible, false);
      assert.match(result.reasons.join(' '), /不足2分钟/);
      task(s, b.id).start = clock('10:40');
      result = candidate(s, a.id, '装卸', 'P01');
      assert.equal(result.eligible, true);
      s.routes = s.routes.filter((r) => !(r.from === 'A01' && r.to === 'B02'));
      assert.equal(candidate(s, a.id, '装卸', 'P01').eligible, false);
      return { shortByMinutes: 2, exactDeadline: '通过', missingDirection: '待核' };
    }
  ],
  [
    'S05',
    'FR-05、FR-06',
    '多人多岗、部分派工与原子换派',
    () => {
      let s = base();
      assert.equal(view(s, dispatch).summary.gaps, 5);
      s = seat(s, 'T03', '监装', 'P02');
      assert.deepEqual(view(s, dispatch).tasks.find((t) => t.id === 'T03').gaps, {
        装卸: 1,
        监装: 0
      });
      assert.throws(() => seat(s, 'T03', '装卸', 'P02'), /两个名额/);
      const once = structuredClone(s);
      s = seat(s, 'T03', '监装', 'P02');
      assert.deepEqual(s, once);
      assert.throws(
        () =>
          doAt(
            s,
            {
              type: 'assign',
              taskId: 'T03',
              role: '监装',
              staffId: 'P01',
              replaceStaffId: 'P02',
              reason: '临时换人'
            },
            '09:00'
          ),
        /资格/
      );
      assert.deepEqual(s, once);
      s = doAt(
        s,
        {
          type: 'assign',
          taskId: 'T03',
          role: '监装',
          staffId: 'P03',
          replaceStaffId: 'P02',
          reason: '支援换班'
        },
        '09:00'
      );
      assert.equal(task(s, 'T03').assignments[0].staffId, 'P03');
      checkLedger(s);
      return { remainingSlots: 1, finalInspector: 'P03', repeatedSeats: 0 };
    }
  ],
  [
    'S06',
    'FR-07、FR-11',
    '暂停、收尾、实际释放与重复反馈',
    () => {
      let s = startOne();
      s = feedback(s, 'T01', 'pause', '10:03', 'P01');
      s = feedback(s, 'T01', 'resume', '10:06', 'P01');
      s = doAt(s, { type: 'cancel', taskId: 'T01', reason: '余项终止' }, '10:10');
      assert.equal(task(s, 'T01').status, 'closing');
      assert.equal(view(s, dispatch).summary.open, 1);
      const t = {
        ...structuredClone(demo.tasks[0]),
        id: 'TNEW',
        name: '现场接续',
        start: clock('10:12'),
        end: clock('10:24'),
        needs: { 装卸: 1 }
      };
      s = doAt(s, { type: 'addTask', task: t }, '10:11');
      assert.equal(candidate(s, t.id, '装卸', 'P01').eligible, false);
      s = feedback(s, 'T01', 'release', '10:12', 'P01');
      assert.equal(candidate(s, t.id, '装卸', 'P01').eligible, true);
      const before = structuredClone(s);
      s = feedback(s, 'T01', 'release', '10:12', 'P01');
      assert.deepEqual(s, before);
      s = apply(
        s,
        {
          type: 'progress',
          taskId: 'T01',
          action: 'release',
          staffId: 'P01',
          at: '2026-12-02T10:12:00+08:00'
        },
        crew('P01')
      );
      assert.deepEqual(s, before);
      checkLedger(s);
      return {
        cancelled: view(s, dispatch).summary.cancelled,
        actualRelease: task(s, 'T01').releasedAt
      };
    }
  ],
  [
    'S07',
    'FR-08',
    '在办延迟影响后项，独立工作维持分工',
    () => {
      let s = startOne();
      const t = {
        ...structuredClone(demo.tasks[2]),
        needs: { 装卸: 1 },
        stand: 'A01',
        start: clock('10:30'),
        end: clock('11:00')
      };
      s = doAt(s, { type: 'addTask', task: t }, '10:01');
      s = seat(s, 'T03', '装卸', 'P01');
      const independent = {
        ...structuredClone(t),
        id: 'T04',
        name: '独立确认',
        needs: { 装卸: 1 }
      };
      s = doAt(s, { type: 'addTask', task: independent }, '10:02');
      s = seat(s, 'T04', '装卸', 'P04');
      s = doAt(s, { type: 'changeFlight', flightId: 'F01', scheduledAt: clock('10:10') }, '10:03');
      assert.equal(task(s, 'T01').actualStart, clock('10:00'));
      assert.equal(task(s, 'T03').assignments.length, 0);
      assert.match(task(s, 'T03').exceptions.at(-1).reasons.join(' '), /晚5分钟/);
      assert.equal(task(s, 'T04').assignments[0].staffId, 'P04');
      checkLedger(s);
      return { delayMinutes: 5, unchangedWorker: 'P04' };
    }
  ],
  [
    'S08',
    'FR-09',
    '原机位已到场，改位再次核实可达',
    () => {
      let s = oneTask();
      s = seat(s, 'T01', '装卸', 'P01');
      s = feedback(s, 'T01', 'arrive', '09:58', 'P01');
      s = doAt(s, { type: 'changeFlight', flightId: 'F01', stand: 'B02' }, '09:59');
      assert.equal(task(s, 'T01').assignments.length, 0);
      assert.match(task(s, 'T01').exceptions[0].reasons.join(' '), /不足14分钟/);
      assert.equal(s.staff[0].positions[0].stand, 'A01');
      checkLedger(s);
      return { previousConfirmedStand: 'A01', newStand: 'B02', shortByMinutes: 14 };
    }
  ],
  [
    'S09',
    'FR-10',
    '缺勤波及两项，提前返岗保留替补',
    () => {
      let s = oneTask();
      const t = task(s, 'T01'),
        t2 = {
          ...structuredClone(t),
          id: 'T04',
          name: '后续搬运',
          start: clock('11:00'),
          end: clock('11:30')
        };
      s = doAt(s, { type: 'addTask', task: t2 }, '08:10');
      s = seat(s, 'T01', '装卸', 'P01');
      s = seat(s, 'T04', '装卸', 'P01');
      s = doAt(
        s,
        { type: 'absence', staffId: 'P01', from: clock('09:55'), to: clock('12:00') },
        '09:55'
      );
      assert.deepEqual(
        s.tasks.map((t) => t.assignments.length),
        [0, 0]
      );
      s = seat(s, 'T04', '装卸', 'P04');
      s = doAt(s, { type: 'return', staffId: 'P01' }, '10:50');
      assert.equal(task(s, 'T04').assignments[0].staffId, 'P04');
      checkLedger(s);
      return { affectedTasks: 2, earlyReturn: clock('10:50'), replacement: 'P04' };
    }
  ],
  [
    'S10',
    'FR-12',
    '跨日执行分段与缺额责任分别接手',
    () => {
      let s = oneTask();
      const t = s.tasks[0];
      t.start = clock('23:50');
      t.end = clock('00:30', 1);
      for (const p of s.staff) {
        p.availableTo = clock('02:00', 1);
        for (const q of p.skills) q.to = p.availableTo;
      }
      const gap = {
        ...structuredClone(t),
        id: 'TG',
        name: '交班后续事项',
        start: clock('00:40', 1),
        end: clock('01:00', 1)
      };
      s = doAt(s, { type: 'addTask', task: gap }, '08:20');
      s = seat(s, 'T01', '装卸', 'P01');
      s = feedback(s, 'T01', 'arrive', '23:46', 'P01');
      s = feedback(s, 'T01', 'start', '23:50', 'P01');
      s = doAt(s, { type: 'offerHandover', kind: 'execution', taskId: 'T01', to: 'P04' }, '23:55');
      s = doAt(s, { type: 'offerHandover', kind: 'gap', taskId: 'TG', to: lead.id }, '23:55');
      assert.equal(task(s, 'T01').assignments[0].staffId, 'P01');
      s = doAt(
        s,
        { type: 'acceptHandover', kind: 'execution', taskId: 'T01' },
        '00:05',
        crew('P04'),
        1
      );
      assert.equal(task(s, 'TG').owner, '当班调度');
      s = doAt(s, { type: 'acceptHandover', kind: 'gap', taskId: 'TG' }, '00:08', lead, 1);
      assert.equal(task(s, 'T01').worked[0].to, clock('00:05', 1));
      assert.equal(task(s, 'T01').assignments[0].staffId, 'P04');
      assert.equal(task(s, 'TG').owner, lead.id);
      assert.equal(view(s, dispatch).summary.gaps, 1);
      checkLedger(s);
      return { releasedAt: clock('00:05', 1), gapTransferredAt: clock('00:08', 1), taskCount: 2 };
    }
  ],
  [
    'S11',
    'FR-13',
    '班末快照保留当时认识，迟报另记',
    () => {
      let s = startOne();
      s = doAt(s, { type: 'closeShift', shiftId: '班末初核' }, '10:30');
      s = feedback(s, 'T01', 'finish', '10:24', 'P01');
      assert.equal(view(s, dispatch).summary.done, 1);
      s = doAt(s, { type: 'closeShift', shiftId: '班末复核' }, '10:30');
      assert.deepEqual(
        s.reports.map((r) => r.summary.open),
        [1, 0]
      );
      const h = s.history.find((x) => x.type === 'progress' && x.detail.includes('finish'));
      assert.equal(h.at, clock('10:24'));
      assert.ok(h.recordedAt);
      checkLedger(s);
      return { originalOpen: 1, reviewedDone: 1, actualFinish: h.at, registeredAt: h.recordedAt };
    }
  ],
  [
    'S12',
    'FR-05、FR-07',
    '班组只能查看和反馈授权分工',
    () => {
      let s = oneTask();
      s = seat(s, 'T01', '装卸', 'P01');
      const outsider = crew('P04');
      const v = view(s, outsider);
      assert.equal(v.tasks.length, 0);
      assert.equal(v.history.length, 0);
      assert.throws(
        () => doAt(s, { type: 'progress', taskId: 'T01', action: 'start' }, '10:00', outsider),
        (e) => e.code === 'DENIED'
      );
      assert.throws(
        () =>
          doAt(s, { type: 'progress', taskId: 'not-in-scope', action: 'start' }, '10:00', outsider),
        (e) => e.code === 'DENIED'
      );
      assert.deepEqual(view(s, crew('P01')).tasks[0].candidates, {});
      checkLedger(s);
      return { outsideTeamTasks: 0, ownTasks: 1 };
    }
  ]
];
function run() {
  const results = cases.map(([id, requirements, name, execute]) => {
    try {
      return { id, requirements, name, result: 'PASS', evidence: execute() };
    } catch (err) {
      return { id, requirements, name, result: 'FAIL', error: err.message };
    }
  });
  const suites = [
    [
      'A00',
      'FR-02、FR-04、FR-05',
      () => require('./assignment-scenarios.cjs').runAssignmentScenarios()
    ],
    [
      'C00',
      'FR-01、FR-06、FR-09、FR-12、FR-13',
      () => require('./case-scenarios.cjs').runCaseScenarios()
    ]
  ];
  for (const [id, requirements, runGroup] of suites) {
    try {
      const items = runGroup();
      if (!Array.isArray(items) || !items.length) throw new Error('场景集为空');
      for (const item of items) {
        const ok = item.passed !== false && item.result !== 'FAIL';
        results.push({
          id: item.id,
          name: item.name || item.id,
          requirements: item.requirements,
          result: ok ? 'PASS' : 'FAIL',
          evidence: item.observed ?? item.evidence,
          error: item.error
        });
      }
    } catch (error) {
      results.push({
        id,
        name: '新增业务场景执行中断',
        requirements,
        result: 'FAIL',
        error: error.message
      });
    }
  }
  const coverage = require('./requirements.cjs').trace(results);
  return {
    title: '机场地勤保障分配业务模拟验证',
    version: '1.1.0',
    generatedAt: new Date().toISOString(),
    input: '匿名模拟数据',
    cases: results.length,
    passed: results.filter((x) => x.result === 'PASS').length,
    coverage,
    results
  };
}
if (require.main === module) {
  try {
    const args = process.argv.slice(2);
    if (args.length && !(args.length === 2 && args[0] === '--out' && args[1]))
      throw Error('用法：node simulate.cjs [--out 新的报告文件路径]');
    const report = run(),
      data = JSON.stringify(report, null, 2) + '\n';
    if (args.length) {
      fs.writeFileSync(args[1], data, { flag: 'wx', encoding: 'utf8' });
      console.log(report.passed + '/' + report.cases + '，报告已输出 ' + args[1]);
    } else process.stdout.write(data);
    if (report.passed !== report.cases || report.coverage.some((r) => r.result !== 'PASS'))
      process.exitCode = 1;
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
module.exports = { cases, run };
