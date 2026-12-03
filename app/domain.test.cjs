'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { validate, emptyState, view, apply } = require('./domain.cjs');
const { cases } = require('./simulate.cjs');
const demo = require('./demo.json');
const d = { id: '当班甲', role: 'dispatcher' },
  sup = { id: '主管', role: 'supervisor' };
const crew = (id) => ({ id: '值班-' + id, role: 'crew', staffId: id });
const dt = (hhmm) => '2026-12-02T' + hhmm + ':00+08:00';
const run = (s, cmd, h = '08:10', actor = d) => apply(s, { ...cmd, at: dt(h) }, actor);
const sample = () => structuredClone(demo);
function single() {
  const s = sample();
  s.tasks.splice(1);
  s.tasks[0].needs = { 装卸: 1 };
  return s;
}
function assigned() {
  return run(single(), { type: 'assign', taskId: 'T01', staffId: 'P01', role: '装卸' });
}
function live() {
  let s = assigned();
  s = run(
    s,
    { type: 'progress', taskId: 'T01', action: 'arrive', staffId: 'P01' },
    '09:55',
    crew('P01')
  );
  return run(
    s,
    { type: 'progress', taskId: 'T01', action: 'start', staffId: 'P01' },
    '10:00',
    crew('P01')
  );
}
for (const [id, fr, name, fn] of cases) test(id + ' ' + fr + ' ' + name, fn);
test('空库、示例和投影视图均不改变原资料', () => {
  for (const s of [emptyState(), sample()]) {
    assert.equal(validate(s), true);
    const before = structuredClone(s),
      v = view(s, d);
    v.tasks.splice(0);
    v.staff.splice(0);
    assert.deepEqual(s, before);
  }
  const s = sample();
  assert.throws(() => run(s, { type: 'cancel', taskId: 'T01', reason: '' }), /原因/);
  assert.equal(s.tasks[0].status, 'planned');
  assert.equal(s.history.length, 0);
});
test('导入拒绝重复航段身份、任务循环及无效日期', () => {
  const s = sample();
  s.flights.push({ ...s.flights[0], id: 'F10' });
  assert.throws(() => validate(s), /重复/);
  const x = sample();
  x.tasks[0].dependsOn = ['T02'];
  assert.throws(() => validate(x), /循环/);
  const y = sample();
  y.flights[0].date = '2026-02-30';
  assert.throws(() => validate(y), /日期/);
  y.flights[0].date = '2026-12-02';
  y.flights[0].scheduledAt = '2026-12-02T10:00';
  assert.throws(() => validate(y), /时区/);
});
test('验证正式分工及实际历史结构', () => {
  const s = assigned();
  s.staff[0].skills = [];
  assert.throws(() => validate(s), /资格/);
  const y = sample();
  y.tasks[0].worked = [{ staffId: '伪造', role: '装卸' }];
  assert.throws(() => validate(y), /历史/);
  const z = sample();
  z.tasks[0].assignments.push({ role: '装卸', staffId: '错误' });
  assert.throws(() => validate(z), /无效/);
});
test('同名的独立追加、共用航段、资料待核', () => {
  let s = single();
  const t = {
    ...structuredClone(s.tasks[0]),
    id: 'T04',
    linkedFlightIds: ['F02'],
    start: null,
    end: null,
    stand: null,
    occurrence: '增补一'
  };
  s = run(s, { type: 'addTask', task: t });
  s = run(s, { type: 'addTask', task: t });
  assert.equal(s.tasks.length, 2);
  const v = view(s, d).tasks[1];
  assert.ok(v.warnings.length >= 2);
  assert.ok(v.candidates['装卸'].every((p) => !p.eligible));
  assert.deepEqual(v.linkedFlightIds, ['F02']);
  assert.throws(() => run(s, { type: 'addTask', task: { ...t, id: 'T05' } }), /相同作业/);
});
test('一人多段授权可连续覆盖，存在一分钟断档则拒绝', () => {
  const s = single(),
    p = s.staff[0],
    q = p.skills[0];
  p.skills = [
    { ...q, to: dt('10:10') },
    { ...q, from: dt('10:10') }
  ];
  assert.equal(
    validate(run(s, { type: 'assign', taskId: 'T01', staffId: 'P01', role: '装卸' })),
    true
  );
  p.skills[1].from = dt('10:11');
  assert.throws(
    () => run(s, { type: 'assign', taskId: 'T01', staffId: 'P01', role: '装卸' }),
    /资格/
  );
});
test('到岗未核、同地点准备时间和最晚到位独立于拟开工', () => {
  let s = single();
  s.staff[0].present = false;
  assert.throws(
    () => run(s, { type: 'assign', taskId: 'T01', staffId: 'P01', role: '装卸' }),
    /到岗/
  );
  s = single();
  s.tasks[0].latestArrival = dt('08:03');
  s.routes.find((r) => r.from === 'A01' && r.to === 'A01').minutes = 5;
  assert.throws(
    () => run(s, { type: 'assign', taskId: 'T01', staffId: 'P01', role: '装卸' }),
    /不足2分钟/
  );
});
test('在途被取消后，须先确认实际位置才能再次派工', () => {
  let s = assigned();
  const person = crew('P01'),
    id = 'T01';
  s = run(s, { type: 'progress', taskId: id, action: 'depart', staffId: 'P01' }, '09:50', person);
  s = run(s, { type: 'cancel', taskId: id, reason: '停止本项' }, '09:55');
  const newTask = {
    ...structuredClone(demo.tasks[0]),
    needs: { 装卸: 1 },
    id: 'TR',
    name: '重新保障',
    stand: 'B02'
  };
  s = run(s, { type: 'addTask', task: newTask }, '09:55');
  const cmd = { type: 'assign', taskId: 'TR', staffId: 'P01', role: '装卸' };
  assert.throws(() => run(s, cmd, '09:55'), /位置待核/);
  s = run(
    s,
    { type: 'progress', taskId: id, action: 'locate', stand: 'B02', staffId: 'P01' },
    '09:59',
    person
  );
  s = run(s, cmd, '10:00');
  assert.equal(s.tasks[1].assignments[0].staffId, 'P01');
  assert.equal(validate(s), true);
});
test('有限缺勤预计结束仍须核实返岗，核实可用起点恰好贴边', () => {
  let s = single();
  s = run(s, { type: 'absence', staffId: 'P01', from: dt('09:00'), to: dt('09:55') }, '09:00');
  const cmd = { type: 'assign', taskId: 'T01', staffId: 'P01', role: '装卸' };
  assert.throws(() => run(s, cmd, '09:56'), /返岗/);
  s = run(s, { type: 'return', staffId: 'P01', stand: 'A01' }, '10:00');
  s = run(s, cmd, '10:00');
  assert.equal(validate(s), true);
});
test('已抵旧位的人员改位后需重新反馈，原到场作为事实保留', () => {
  let s = assigned();
  s = run(s, { type: 'progress', taskId: 'T01', staffId: 'P01', action: 'arrive' }, '09:05');
  s = run(s, { type: 'changeFlight', flightId: 'F01', stand: 'B02' }, '09:10');
  assert.equal(s.tasks[0].assignments[0].arrivedAt, undefined);
  assert.equal(s.tasks[0].feedback[0].action, 'arrive');
  assert.throws(
    () => run(s, { type: 'progress', taskId: 'T01', action: 'start' }, '10:00'),
    /到齐/
  );
});
test('迟报更正保留前值、后值、原因和两个时刻', () => {
  let s = live();
  s = run(s, { type: 'progress', taskId: 'T01', action: 'finish' }, '10:19');
  const cmd = {
    type: 'correctProgress',
    taskId: 'T01',
    field: 'actualEnd',
    value: dt('10:21'),
    reason: '现场复核'
  };
  assert.throws(
    () => run(s, cmd, '11:00'),
    (e) => e.code === 'DENIED'
  );
  s = run(s, cmd, '11:00', sup);
  assert.equal(s.tasks[0].actualEnd, dt('10:21'));
  assert.match(s.history.at(-1).detail, /10:19.+10:21.+现场复核/);
  assert.equal(s.tasks[0].feedback.at(-1).at, dt('10:19'));
  assert.ok(s.history.at(-1).recordedAt);
});
test('暂停或到预计结束仍未完工的人员不可当作已释放', () => {
  let s = live();
  s = run(s, { type: 'progress', taskId: 'T01', action: 'pause' }, '10:05');
  const t = {
    ...structuredClone(demo.tasks[0]),
    id: 'TB',
    name: '独立后项',
    start: dt('10:30'),
    end: dt('10:50')
  };
  s = run(s, { type: 'addTask', task: t }, '10:27');
  assert.throws(
    () => run(s, { type: 'assign', taskId: 'TB', role: '装卸', staffId: 'P01' }, '10:28'),
    /冲突/
  );
});
test('实际接手前的历史工时归原人员，新人员仅占接手后剩余工作', () => {
  let s = live();
  s = run(s, { type: 'offerHandover', kind: 'execution', taskId: 'T01', to: 'P04' }, '10:05');
  assert.throws(
    () =>
      run(s, { type: 'acceptHandover', kind: 'execution', taskId: 'T01' }, '10:10', crew('P02')),
    (e) => e.code === 'DENIED'
  );
  s = run(s, { type: 'acceptHandover', kind: 'execution', taskId: 'T01' }, '10:10', crew('P04'));
  s = run(s, { type: 'progress', taskId: 'T01', action: 'finish' }, '10:25', crew('P04'));
  const t = {
    ...structuredClone(demo.tasks[0]),
    id: 'TX',
    name: '历史占用核验',
    start: dt('10:01'),
    end: dt('10:05'),
    needs: { 装卸: 1 }
  };
  s = run(s, { type: 'addTask', task: t }, '10:26');
  assert.throws(
    () => run(s, { type: 'assign', taskId: 'TX', staffId: 'P01', role: '装卸' }, '10:26'),
    /冲突/
  );
  s = run(s, { type: 'assign', taskId: 'TX', staffId: 'P04', role: '装卸' }, '10:26');
  assert.equal(validate(s), true);
});
test('只读用户不可变更；班组成员不可代其他人传出实际到位', () => {
  const s = assigned();
  assert.throws(
    () =>
      run(s, { type: 'cancel', taskId: 'T01', reason: '终止' }, '10:00', {
        id: '阅',
        role: 'viewer'
      }),
    (e) => e.code === 'DENIED'
  );
  assert.throws(
    () =>
      run(
        s,
        { type: 'progress', taskId: 'T01', staffId: 'P02', action: 'arrive' },
        '10:00',
        crew('P01')
      ),
    (e) => e.code === 'DENIED'
  );
  const own = view(s, { id: 'group', role: 'crew', team: '地服一组' });
  assert.equal(own.tasks.length, 1);
  assert.deepEqual(
    own.staff.map((p) => p.id),
    ['P01', 'P02']
  );
  assert.deepEqual(own.routes, []);
});
test('任务窗口修订触发当次复核，保留已派历史', () => {
  let s = assigned();
  s = run(
    s,
    {
      type: 'reviseTask',
      taskId: 'T01',
      reason: '最晚完成提前',
      changes: { latestEnd: dt('10:20') }
    },
    '09:20'
  );
  assert.equal(s.tasks[0].assignments.length, 0);
  assert.ok(s.tasks[0].exceptions[0].reasons.some((x) => x.includes('最晚完成')));
  assert.equal(s.history[0].type, 'assign');
  assert.equal(validate(s), true);
});
test('资格与待核三态可区分；缺失地点不抵销已知的硬性资格约束', () => {
  const s = single(),
    eligible = view(s, d).tasks[0].candidates['装卸'][0];
  assert.equal(eligible.decision, 'eligible');
  s.tasks[0].stand = null;
  s.staff[0].skills = [];
  const candidates = view(s, d).tasks[0].candidates['装卸'];
  assert.equal(candidates.find((p) => p.staffId === 'P02').decision, 'pending');
  assert.equal(candidates.find((p) => p.staffId === 'P01').decision, 'ineligible');
});
test('两人实际占用、历史分段和已开工任务不得伪造双占', () => {
  const s = live();
  const original = s.tasks[0];
  s.tasks.push({ ...structuredClone(original), id: 'TO', name: '额外记录' });
  assert.throws(() => validate(s), /重叠/);
  s.tasks.pop();
  original.assignments = [];
  assert.throws(() => validate(s), /岗位不完整/);
});
test('五项核账，新增、换派与补员不改变去向合计', () => {
  let s = single();
  for (const [i, start, end] of [
    [2, '10:30', '10:45'],
    [3, '11:00', '11:15'],
    [4, '11:30', '11:45']
  ]) {
    s = run(s, {
      type: 'addTask',
      task: {
        ...structuredClone(s.tasks[0]),
        id: 'T0' + i,
        name: '班前工作' + i,
        start: dt(start),
        end: dt(end)
      }
    });
  }
  assert.equal(s.tasks.length, 4);
  s = run(s, {
    type: 'addTask',
    task: {
      ...structuredClone(s.tasks[0]),
      id: 'T05',
      name: '新增保障',
      start: dt('12:00'),
      end: dt('12:15')
    }
  });
  for (const id of ['T01', 'T02'])
    s = run(s, { type: 'assign', taskId: id, staffId: 'P01', role: '装卸' });
  s = run(s, {
    type: 'assign',
    taskId: 'T02',
    staffId: 'P02',
    replaceStaffId: 'P01',
    reason: '交班换派',
    role: '装卸'
  });
  for (const [id, person, arrive, start, end] of [
    ['T01', 'P01', '09:58', '10:00', '10:22'],
    ['T02', 'P02', '10:29', '10:30', '10:44']
  ]) {
    for (const [action, h] of [
      ['arrive', arrive],
      ['start', start],
      ['finish', end]
    ])
      s = run(s, { type: 'progress', taskId: id, action, staffId: person }, h, crew(person));
  }
  s = run(s, { type: 'cancel', taskId: 'T03', reason: '本项取消' }, '10:55');
  for (const id of ['T04', 'T05']) {
    s = run(s, { type: 'offerHandover', taskId: id, kind: 'gap', to: sup.id }, '11:00');
    s = run(s, { type: 'acceptHandover', taskId: id, kind: 'gap' }, '11:03', sup);
  }
  s = run(s, { type: 'closeShift', shiftId: '上午初核' }, '11:05');
  assert.deepEqual(s.reports[0].summary, {
    total: 5,
    done: 2,
    cancelled: 1,
    open: 2,
    gaps: 2,
    participantCount: 3,
    actualParticipantCount: 2
  });
  assert.equal(s.reports[0].rows.filter((x) => x.owner === sup.id).length, 2);
  assert.equal(validate(s), true);
});
test('TC-05 换位恰迟四分钟、两项缺勤和返岗后追溯', () => {
  let s = single();
  s.staff = s.staff.filter((p) => ['P01', 'P04'].includes(p.id));
  s.flights[1].stand = 'A01';
  s.flights.push({ ...s.flights[0], id: 'F03', number: '演练第三航段', stand: 'B02' });
  for (const route of s.routes) if (route.from !== route.to) route.minutes = 12;
  const template = s.tasks[0];
  function task(id, flightId, name, place, start, end) {
    return {
      ...structuredClone(template),
      id,
      flightId,
      name,
      stand: place,
      start: dt(start),
      end: dt(end),
      latestArrival: dt(start)
    };
  }
  s.tasks = [
    task('TA', 'F01', '前项', 'A01', '10:30', '11:00'),
    task('TB', 'F02', '待换位作业', 'A01', '11:08', '11:18'),
    task('TC', 'F01', '甲的后续工作', 'A01', '11:20', '11:50'),
    task('TD', 'F03', '乙的后续工作', 'B02', '11:35', '11:45')
  ];
  const find = (v, id) => v.tasks.find((t) => t.id === id);
  const candidate = (v, id, person) =>
    find(v, id).candidates['装卸'].find((p) => p.staffId === person);
  for (const [taskId, staffId] of [
    ['TA', 'P01'],
    ['TB', 'P01'],
    ['TC', 'P01'],
    ['TD', 'P04']
  ]) {
    s = run(s, { type: 'assign', role: '装卸', taskId, staffId });
  }
  for (const [action, time] of [
    ['arrive', '10:28'],
    ['start', '10:30'],
    ['finish', '11:00']
  ]) {
    s = run(s, { type: 'progress', taskId: 'TA', staffId: 'P01', action }, time, crew('P01'));
  }
  s = run(s, { type: 'changeFlight', flightId: 'F02', stand: 'B02' }, '11:01');
  let v = view(s, d);
  const reasons = candidate(v, 'TB', 'P01').reasons.join(' ');
  assert.match(reasons, /不足4分钟/);
  assert.ok(reasons.includes(new Date(dt('11:12')).toISOString()));
  assert.equal(find(v, 'TA').actualStand, 'A01');
  assert.equal(find(v, 'TA').actualEnd, dt('11:00'));
  assert.equal(candidate(v, 'TB', 'P04').decision, 'eligible');
  s = run(s, { type: 'assign', taskId: 'TB', staffId: 'P04', role: '装卸' }, '11:02');
  assert.equal(find(s, 'TD').assignments[0].staffId, 'P04');
  s = run(s, { type: 'absence', staffId: 'P04', from: dt('11:05'), to: dt('12:00') }, '11:05');
  v = view(s, d);
  for (const [id, deadline] of [
    ['TB', '11:08'],
    ['TD', '11:35']
  ]) {
    const row = find(v, id);
    assert.deepEqual(row.gaps, { 装卸: 1 });
    assert.equal(row.latestArrival, dt(deadline));
    assert.ok(row.owner);
    assert.ok(row.candidates['装卸'].every((p) => !p.eligible));
    assert.match(candidate(v, id, 'P04').reasons.join(' '), /缺勤/);
  }
  assert.match(candidate(v, 'TD', 'P01').reasons.join(' '), /冲突 TC/);
  s = run(s, { type: 'return', staffId: 'P04', stand: 'B02' }, '12:00');
  assert.deepEqual(
    ['TB', 'TD'].map((id) => find(s, id).assignments.length),
    [0, 0]
  );
  assert.equal(s.staff.find((p) => p.id === 'P04').absences[0].to, dt('12:00'));
  assert.equal(validate(s), true);
});
test('TC-08 同一班四增一、补人与改派、两类余项接手、冻结核账及迟报', () => {
  let s = single();
  const template = s.tasks[0];
  function item(id, start, end, needs) {
    return {
      ...structuredClone(template),
      id,
      name: '班次事项' + id,
      owner: d.id,
      start: dt(start),
      end: dt(end),
      latestArrival: dt(start),
      needs
    };
  }
  s.tasks = [
    item('一', '14:00', '14:15', { 装卸: 2 }),
    item('二', '14:20', '14:35', { 装卸: 1 }),
    item('三', '15:00', '15:20', { 装卸: 1 }),
    item('四', '15:50', '16:25', { 装卸: 1 })
  ];
  const find = (v, id) => v.tasks.find((t) => t.id === id);
  for (const [taskId, staffId] of [
    ['一', 'P01'],
    ['二', 'P01'],
    ['三', 'P01'],
    ['四', 'P02']
  ])
    s = run(s, { type: 'assign', taskId, staffId, role: '装卸' }, '13:00');
  let v = view(s, d);
  assert.equal(v.tasks.length, 4);
  assert.equal(find(v, '一').gaps['装卸'], 1);
  s = run(s, { type: 'addTask', task: item('五', '16:15', '16:35', { 乙岗: 1 }) }, '13:10');
  s = run(s, { type: 'assign', taskId: '一', staffId: 'P02', role: '装卸' }, '13:11');
  s = run(
    s,
    {
      type: 'assign',
      taskId: '二',
      staffId: 'P03',
      replaceStaffId: 'P01',
      reason: '班中改派',
      role: '装卸'
    },
    '13:12'
  );
  v = view(s, d);
  assert.equal(v.tasks.length, 5);
  assert.equal(find(v, '一').gaps['装卸'], 0);
  assert.equal(find(v, '二').assignments[0].staffId, 'P03');
  assert.ok(find(v, '五').candidates['乙岗'].every((p) => p.decision === 'ineligible'));
  for (const [taskId, staffId, action, time] of [
    ['一', 'P01', 'arrive', '13:58'],
    ['一', 'P02', 'arrive', '13:59'],
    ['一', 'P01', 'start', '14:00'],
    ['一', 'P01', 'finish', '14:15'],
    ['二', 'P03', 'arrive', '14:18'],
    ['二', 'P03', 'start', '14:20'],
    ['二', 'P03', 'finish', '14:35']
  ])
    s = run(s, { type: 'progress', taskId, staffId, action }, time, crew(staffId));
  s = run(s, { type: 'cancel', taskId: '三', reason: '开工前取消' }, '14:40');
  for (const [action, time] of [
    ['arrive', '15:48'],
    ['start', '15:50']
  ])
    s = run(s, { type: 'progress', taskId: '四', staffId: 'P02', action }, time, crew('P02'));
  s = run(
    s,
    {
      type: 'offerHandover',
      taskId: '四',
      kind: 'execution',
      to: 'P04',
      completedWork: '首段搬运完成',
      remainingWork: '余下搬运与交接'
    },
    '15:57'
  );
  s = run(s, { type: 'offerHandover', taskId: '五', kind: 'gap', to: sup.id }, '15:58');
  assert.equal(find(s, '四').assignments[0].staffId, 'P02');
  assert.equal(find(s, '五').owner, d.id);
  s = run(s, { type: 'acceptHandover', taskId: '四', kind: 'execution' }, '16:00', crew('P04'));
  assert.equal(find(s, '五').owner, d.id);
  s = run(s, { type: 'acceptHandover', taskId: '五', kind: 'gap' }, '16:00', sup);
  s = run(s, { type: 'closeShift', shiftId: '16时班末' }, '16:00');
  const frozen = structuredClone(s.reports[0]);
  const expected = { total: 5, done: 2, cancelled: 1, open: 2, gaps: 1 };
  const expectedReport = { ...expected, participantCount: 7, actualParticipantCount: 5 };
  assert.deepEqual(frozen.summary, expectedReport);
  assert.equal(frozen.rows.find((r) => r.id === '一').staffIds.length, 2);
  const moving = frozen.rows.find((r) => r.id === '四'),
    gap = frozen.rows.find((r) => r.id === '五');
  assert.equal(moving.actualStart, dt('15:50'));
  assert.equal(moving.staffIds[0], 'P04');
  assert.deepEqual(
    [moving.worked[0].staffId, moving.worked[0].from, moving.worked[0].to],
    ['P02', dt('15:50'), dt('16:00')]
  );
  assert.equal(moving.worked[0].completedWork, '首段搬运完成');
  assert.equal(moving.handover.execution.remainingWork, '余下搬运与交接');
  assert.equal(gap.owner, sup.id);
  assert.equal(gap.handover.gap.acceptedAt, dt('16:00'));
  assert.equal(gap.latestArrival, dt('16:15'));
  assert.deepEqual(gap.gaps, { 乙岗: 1 });
  const original = s.history.length;
  s = run(
    s,
    { type: 'progress', taskId: '一', staffId: 'P01', action: 'finish' },
    '14:15',
    crew('P01')
  );
  assert.equal(s.history.length, original);
  assert.deepEqual(view(s, d).summary, expected);
  s = run(s, { type: 'closeShift', shiftId: '16时10分初核' }, '16:10');
  assert.deepEqual(s.reports[1].summary, expectedReport);
  s = run(
    s,
    { type: 'progress', taskId: '四', staffId: 'P04', action: 'finish' },
    '16:07',
    crew('P04')
  );
  s = run(s, { type: 'closeShift', shiftId: '16时10分复核' }, '16:10');
  assert.deepEqual(s.reports[0], frozen);
  assert.equal(s.reports[1].summary.done, 2);
  assert.deepEqual(s.reports[2].summary, {
    total: 5,
    done: 3,
    cancelled: 1,
    open: 1,
    gaps: 1,
    participantCount: 7,
    actualParticipantCount: 5
  });
  assert.equal(find(s, '四').actualEnd, dt('16:07'));
  const late = s.history.findLast((h) => h.type === 'progress' && h.taskId === '四');
  assert.equal(late.at, dt('16:07'));
  assert.ok(late.recordedAt);
  assert.equal(validate(s), true);
});
