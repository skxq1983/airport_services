'use strict';
// Single-shift repeatable measurements. No network, database or airport input is used.
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { apply, view, validate, emptyState } = require('./domain.cjs');

const actor = { id: '演练调度', role: 'dispatcher' };
const epoch = Date.parse('2026-12-02T07:00:00+08:00');
const instant = (minutes) => new Date(epoch + minutes * 60000).toISOString();
const roles = ['装卸', '监装', '交接'];
function sample(taskCount, headCount) {
  if (
    !Number.isInteger(taskCount) ||
    !Number.isInteger(headCount) ||
    taskCount < 4 ||
    taskCount > 2000 ||
    headCount < 2 ||
    headCount > 300 ||
    taskCount > headCount * 24
  )
    throw Error('任务范围4至2000，人员2至300，每人最多24个时间段。');
  const s = emptyState();
  s.asOf = instant(0);
  const places = ['A01', 'B02'];
  s.routes = places.flatMap((from) =>
    places.map((to) => ({ from, to, minutes: from === to ? 0 : 8 }))
  );
  for (let i = 0; i < headCount; i++) {
    s.staff.push({
      id: 'P' + i,
      name: '演练人员' + i,
      team: '班组' + (i % 4),
      stand: places[i % 2],
      present: true,
      availableFrom: instant(0),
      availableTo: instant(900),
      skills: roles.map((role) => ({ role, from: instant(0), to: instant(900) })),
      absences: []
    });
  }
  for (let i = 0; i < taskCount; i++) {
    const leg = Math.floor(i / 4),
      flightId = 'F' + leg,
      stand = places[leg % 2],
      minutes = 30 + Math.floor(i / headCount) * 25;
    if (i % 4 === 0)
      s.flights.push({
        id: flightId,
        number: '演练' + leg,
        date: '2026-12-02',
        direction: 'arrival',
        stand,
        scheduledAt: instant(minutes)
      });
    const role = roles[i % roles.length],
      assignments =
        i % 3 === 0 ? [{ staffId: 'P' + (i % headCount), role, assignedAt: instant(0) }] : [];
    s.tasks.push({
      id: 'T' + i,
      flightId,
      name: '作业' + i,
      occurrence: String(i % 4),
      stand,
      start: instant(minutes),
      end: instant(minutes + 15),
      status: 'planned',
      missingLimitPolicy: { arrival: 'notApplicable', completion: 'notApplicable' },
      needs: { [role]: 1 },
      owner: '当班调度',
      assignments,
      dependsOn: []
    });
  }
  assert.equal(validate(s), true);
  return s;
}
function measure(name, runs, fn) {
  fn();
  fn();
  const raw = [];
  for (let i = 0; i < runs; i++) {
    const start = performance.now();
    fn();
    raw.push(Number((performance.now() - start).toFixed(3)));
  }
  const sorted = [...raw].sort((a, b) => a - b),
    middle = Math.floor(runs / 2);
  return {
    name,
    runs,
    unit: 'ms',
    median:
      runs % 2 ? sorted[middle] : Number(((sorted[middle - 1] + sorted[middle]) / 2).toFixed(3)),
    p95: sorted[Math.ceil(runs * 0.95) - 1],
    max: sorted.at(-1),
    samples: raw
  };
}
function benchmark(tasks = 120, staff = 48, runs = 20) {
  if (!Number.isInteger(runs) || runs < 20 || runs > 200) throw Error('各操作重复次数须为20至200');
  const s = sample(tasks, staff),
    initial = view(s, actor);
  const assign = { type: 'assign', taskId: 'T1', staffId: 'P1', role: roles[1], at: instant(1) };
  const change = { type: 'changeFlight', flightId: 'F0', scheduledAt: instant(42), at: instant(1) };
  const expected = apply(s, change, actor);
  const checks = [
    measure('打开班次清单与候选', runs, () => {
      const res = view(s, actor);
      assert.equal(res.tasks.length, tasks);
      assert.equal(res.tasks[0].candidates[roles[0]].length, staff);
    }),
    measure('确认单项分工并查询可见结果', runs, () => {
      const res = view(apply(s, assign, actor), actor);
      assert.equal(res.tasks[1].assignments[0].staffId, 'P1');
      assert.equal(res.summary.gaps, initial.summary.gaps - 1);
    }),
    measure('复核一次改时并查询可见结果', runs, () => {
      const res = view(apply(s, change, actor), actor);
      assert.equal(res.tasks[0].start, instant(42));
      assert.equal(res.flights[0].scheduledAt, instant(42));
    })
  ];
  return {
    title: '单班次工作量本机重复计时',
    generatedAt: new Date().toISOString(),
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    scope: '单进程领域层；读取状态视图，变更从有效固定初态出发，包含完整可见结果查询与业务断言。',
    excluded: ['网络及认证', '持久化', '浏览器绘制', '多用户排队', '机场真实系统'],
    sampling:
      '每类预热2次，固定样本独立重复，毫秒精度三位。中位数取中央两项平均（偶数次），P95取升序第ceil(0.95n)项。',
    workload: {
      flights: s.flights.length,
      tasks,
      staff,
      concurrentOperators: 1,
      roles: roles.length,
      initialAssignments: tasks - initial.summary.gaps,
      flightChangeAffectedTasks: s.tasks.filter((t) => t.flightId === 'F0').length,
      flightChangeReopenedTasks: new Set(
        expected.history.filter((h) => h.type === 'review').map((h) => h.taskId)
      ).size
    },
    measures: checks,
    acceptance: '现场峰值、多人并发及目标时限须由机场签认并实测，本样本只记录实测数值。'
  };
}
if (require.main === module) {
  try {
    const opts = {};
    for (let i = 2; i < process.argv.length; i += 2) {
      const k = process.argv[i],
        v = process.argv[i + 1];
      if (
        !['--tasks', '--staff', '--runs', '--out'].includes(k) ||
        v === undefined ||
        Object.hasOwn(opts, k)
      )
        throw Error(
          '用法：node performance.cjs [--tasks 数量] [--staff 人数] [--runs 次数] [--out 新文件]'
        );
      opts[k] = v;
    }
    const report = benchmark(
      Number(opts['--tasks'] ?? 120),
      Number(opts['--staff'] ?? 48),
      Number(opts['--runs'] ?? 20)
    );
    const data = JSON.stringify(report, null, 2) + '\n';
    if (opts['--out']) {
      fs.writeFileSync(opts['--out'], data, { flag: 'wx' });
      console.log('三类计时已完成，报告输出 ' + opts['--out']);
    } else process.stdout.write(data);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
module.exports = { sample, benchmark };
