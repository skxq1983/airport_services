'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const conditions = require('./assignment-conditions.cjs');
const domain = require('./domain.cjs');
const { scenarios, stateWithAppointments } = require('./assignment-scenarios.cjs');

const dispatch = { id: '当班调度', role: 'dispatcher' };
const at = (clock) => '2026-12-02T' + clock + ':00+08:00';

test('班组和只读岗位不能修改人员准入条件或决定整段撤销', () => {
  const state = stateWithAppointments();
  for (const actor of [
    { id: '现场', role: 'crew', team: '地服一组' },
    { id: '观察', role: 'viewer' }
  ]) {
    for (const command of [
      { type: 'reviseStaff', staffId: 'P01', changes: { skills: [] }, reason: '待复核' },
      { type: 'cancelFlight', flightId: 'F01', reason: '现场请示' }
    ]) {
      assert.throws(() => domain.apply(state, { ...command, at: at('08:00') }, actor), /权限/);
    }
  }
});

test('人员条件修订的多个字段同时生效，非法时段和替换人员身份应被拒绝', () => {
  const state = stateWithAppointments();
  const snapshot = structuredClone(state);
  for (const changes of [
    { availableFrom: at('20:00'), skills: [] },
    { skills: [{ role: '装卸', from: at('10:00'), to: at('09:00') }] },
    { skillStatus: '隐式放行' },
    { availabilityStatus: '隐式放行' },
    { id: 'P02' },
    { team: '其他班组' },
    { present: '未到' },
    {}
  ]) {
    assert.throws(() =>
      domain.apply(
        state,
        {
          type: 'reviseStaff',
          staffId: 'P01',
          changes,
          reason: '测试独立修订',
          at: at('08:00')
        },
        dispatch
      )
    );
    assert.deepEqual(state, snapshot);
  }
});

test('资格变化保留已开始事实并向本人提示剩余接续风险', () => {
  let state = stateWithAppointments();
  const taskId = 'T01';
  const staffId = 'P01';
  function act(body, clock) {
    state = domain.apply(state, { ...body, at: at(clock) }, dispatch);
  }
  act({ type: 'assign', role: '装卸', staffId, taskId }, '08:00');
  act({ type: 'progress', action: 'arrive', staffId, taskId }, '09:19');
  act({ type: 'progress', action: 'start', staffId, taskId }, '09:20');
  const previous = structuredClone(state.tasks[0]);
  act({ type: 'reviseStaff', staffId, changes: { skills: [] }, reason: '班内资质确认' }, '09:22');
  assert.equal(state.tasks[0].actualStart, previous.actualStart);
  assert.deepEqual(state.tasks[0].feedback, previous.feedback);
  assert.deepEqual(state.tasks[0].assignments, previous.assignments);
  for (const actor of [dispatch, { id: '现场甲', role: 'crew', staffId }]) {
    const own = domain.view(state, actor).tasks.find((t) => t.id === taskId);
    assert.ok(own.warnings.some((label) => label.includes('核实剩余工作接续')));
  }
});

test('整段撤销遇到晚于决定的现场事实，已处理的前项随整次操作回滚', () => {
  let state = stateWithAppointments();
  state.tasks[1].flightId = 'F01';
  function act(command, clock) {
    state = domain.apply(state, { ...command, at: at(clock) }, dispatch);
  }
  act({ type: 'assign', role: '装卸', staffId: 'P01', taskId: 'T03' }, '08:00');
  act({ type: 'progress', action: 'arrive', staffId: 'P01', taskId: 'T03' }, '09:54');
  act({ type: 'progress', action: 'start', staffId: 'P01', taskId: 'T03' }, '10:10');
  const before = structuredClone(state);
  assert.throws(
    () => act({ type: 'cancelFlight', flightId: 'F01', reason: '撤销范围已核' }, '10:05'),
    /撤销早于现场事实/
  );
  assert.deepEqual(state, before);
  act({ type: 'cancelFlight', flightId: 'F01', reason: '撤销范围已核' }, '10:15');
  const field = domain.view(state, { id: '现场甲', role: 'crew', staffId: 'P01' });
  assert.deepEqual(field.flights[0].cancellation.changed, ['T03']);
  assert.equal(field.tasks.length, 1);
  assert.equal(state.flights[0].cancellation.changed.length, 2);
});

test('前序预计延后分别给出开工延迟及最终完工短缺', () => {
  const state = stateWithAppointments();
  state.tasks[0].latestEnd = at('09:50');
  state.tasks[0].externalPrerequisites = [
    {
      name: '放行交接',
      owner: '前序负责人',
      expectedAt: at('09:28')
    }
  ];
  const person = domain
    .view(state, dispatch)
    .tasks[0].candidates.装卸.find((row) => row.staffId === 'P01');
  assert.match(person.reasons.join('；'), /放行交接，预计晚8分钟，按所需时长至最晚完成不足3分钟/);
  assert.equal(person.eligible, false);
});

for (const [id, , name, verify] of scenarios) {
  test(id + ' ' + name, () => {
    assert.ok(verify().length > 0);
  });
}

test('空白时限须用有效的逐项口径，单独登记一项不会推定另一项', () => {
  for (const invalid of [
    null,
    false,
    1,
    [],
    'unknown',
    { arrival: true },
    { arrival: 'specified' },
    { departure: 'notApplicable' },
    { completion: 'notApplicable', other: 'unknown' }
  ]) {
    assert.throws(() => conditions.validateMissingLimitPolicy(invalid));
  }
  for (const allowed of [
    undefined,
    {},
    { arrival: 'notApplicable' },
    { completion: 'unknown' },
    { arrival: 'unknown', completion: 'notApplicable' }
  ]) {
    assert.doesNotThrow(() => conditions.validateMissingLimitPolicy(allowed));
  }
  const task = { missingLimitPolicy: { arrival: 'notApplicable' } };
  assert.deepEqual(conditions.effectiveLimits(task), {
    arrival: { state: 'notApplicable', at: null },
    completion: { state: 'unknown', at: null }
  });
  assert.deepEqual(conditions.missingLimitReasons(task, true), ['最晚完成时限待核']);
});

test('提前到位且横跨午夜，精确到秒计算不足与余量', () => {
  const route = new Map([[JSON.stringify(['甲', '乙']), 12]]);
  const depart = Date.parse('2026-12-02T23:55:30+08:00');
  const deadline = Date.parse('2026-12-03T00:07:00+08:00');
  const late = conditions.travelLeg(route, '甲', '乙', depart, deadline, '后序');
  assert.equal(late.earliestArrivalAt, '2026-12-02T16:07:30.000Z');
  assert.equal(late.slackMinutes, -0.5);
  assert.equal(late.status, 'late');
  const reasons = [];
  conditions.appendTravelReason(late, '后段', reasons);
  assert.match(reasons[0], /后序.*不足1分钟/);
  const spare = conditions.travelLeg(route, '甲', '乙', depart, deadline + 60000, '后序');
  assert.equal(spare.slackMinutes, 0.5);
  assert.equal(spare.status, 'onTime');
});

test('同地零分钟须有通行事实，未知出发点或时限应逐段待核', () => {
  const route = new Map([[JSON.stringify(['甲', '甲']), 0]]);
  const at = Date.parse('2026-12-02T00:00:00Z');
  const local = conditions.travelLeg(route, '甲', '甲', at, at);
  assert.equal(local.routeMinutes, 0);
  assert.equal(local.status, 'onTime');
  assert.equal(local.earliestArrivalAt, local.deadlineAt);
  assert.equal(local.slackMinutes, 0);
  for (const [origin, destination, start, target, expected] of [
    ['甲', '乙', at, at, '通行用时待核'],
    [null, '甲', at, at, '地点待核'],
    ['甲', null, at, at, '地点待核'],
    ['甲', '甲', NaN, at, '出发时刻待核'],
    ['甲', '甲', at, NaN, '出发时刻待核']
  ]) {
    const result = conditions.travelLeg(route, origin, destination, start, target);
    assert.equal(result.slackMinutes, null);
    assert.equal(result.status, 'unknown');
    const reasons = [];
    conditions.appendTravelReason(result, '前段', reasons);
    assert.ok(reasons.some((text) => text.includes(expected)));
  }
});

test('到位晚于计划开工时采用开工界线，明确的到位时刻优先于空白口径', () => {
  const task = {
    status: 'planned',
    latestArrival: '2026-12-02T01:30:00Z',
    missingLimitPolicy: { arrival: 'unknown' }
  };
  const start = Date.parse('2026-12-02T09:20:00+08:00');
  assert.equal(conditions.arrivalDeadline(task, start), start);
  assert.deepEqual(conditions.effectiveLimits(task).arrival, {
    at: task.latestArrival,
    state: 'specified'
  });
  task.latestArrival = '2026-12-02T09:05:00+08:00';
  assert.equal(conditions.arrivalDeadline(task, start), start - 15 * 60000);
  assert.equal(conditions.arrivalDeadline(task, start, { actual: true }), start);
});

test('派工事务识别非法人数、数量含义发生变更前要求明确原因', () => {
  const before = stateWithAppointments();
  const actor = { id: '值班调度员', role: 'dispatcher' };
  const revise = (needs, reason) =>
    domain.apply(
      before,
      {
        type: 'reviseTask',
        taskId: 'T01',
        at: '2026-12-02T08:05:00+08:00',
        changes: { needs },
        reason
      },
      actor
    );
  for (const invalid of [{ 装卸: 1.4 }, { 装卸: '2' }, { 装卸: -1 }, { 装卸: 0 }, [], undefined]) {
    assert.throws(() => revise(invalid, '岗位负责人核实'));
  }
  assert.throws(() => revise({ 装卸: 2 }, ''));
  assert.deepEqual(before.tasks[0].needs, { 装卸: 1 });
});

test('在固定全程之外允许派工，不可利用观察页面改变排班', () => {
  const state = stateWithAppointments();
  const saved = structuredClone(state);
  const supervisor = domain.view(state, { id: '协调席', role: 'supervisor' });
  const first = supervisor.tasks[0].candidates.装卸[0];
  first.travel.inbound.slackMinutes = -100;
  supervisor.tasks[0].timeLimits.arrival.state = 'unknown';
  assert.deepEqual(state, saved);
  const next = domain.view(state, { id: '协调席', role: 'supervisor' });
  assert.ok(next.tasks[0].candidates.装卸[0].travel.inbound.slackMinutes >= 0);
  assert.equal(next.tasks[0].timeLimits.arrival.state, 'specified');
});
