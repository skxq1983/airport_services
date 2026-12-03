'use strict';

const assert = require('node:assert/strict');
const fixture = require('./demo.json');
const domain = require('./domain.cjs');

const desk = { id: '验收席位', role: 'dispatcher' };
const loading = '装卸';
const supervisor = '监装';
const day = '2026-12-02';

function clock(hourMinute) {
  return day + 'T' + hourMinute + ':00+08:00';
}

function instant(hourMinute) {
  return new Date(clock(hourMinute)).toISOString();
}

function task(state, id) {
  const found = state.tasks.find((item) => item.id === id);
  assert.ok(found, '场景需要作业 ' + id);
  return found;
}

function stateWithAppointments() {
  const state = structuredClone(fixture);
  const inserted = state.tasks[0];
  const booked = state.tasks[2];
  Object.assign(inserted, {
    stand: 'A01',
    start: clock('09:20'),
    end: clock('09:45'),
    latestArrival: clock('09:20'),
    needs: { [loading]: 1 },
    dependsOn: [],
    assignments: []
  });
  Object.assign(booked, {
    stand: 'B02',
    start: clock('10:10'),
    end: clock('10:35'),
    latestArrival: clock('09:55'),
    needs: { [loading]: 1 },
    dependsOn: [],
    assignments: []
  });
  state.tasks = [inserted, booked];
  assert.equal(domain.validate(state), true);
  return state;
}

function oneJob() {
  const state = stateWithAppointments();
  state.tasks = state.tasks.slice(0, 1);
  return state;
}

function command(state, body, at = '08:15') {
  return domain.apply(state, { ...body, at: clock(at) }, desk);
}

function assign(state, taskId, staffId = 'P01', role = loading) {
  return command(state, { type: 'assign', taskId, staffId, role });
}

function revise(state, changes, taskId = 'T01') {
  return command(state, {
    type: 'reviseTask',
    taskId,
    changes,
    reason: '当班授权岗位确认'
  });
}

function candidate(state, taskId = 'T01', person = 'P01', role = loading) {
  const result = domain.view(state, desk);
  const row = task(result, taskId);
  return row.candidates[role].find((p) => p.staffId === person);
}

function employees(state, taskId) {
  return task(state, taskId).assignments.map((seat) => seat.staffId);
}

function gap(state, taskId) {
  return task(domain.view(state, desk), taskId).gaps[loading];
}

function verifyLateInsertion() {
  const original = assign(stateWithAppointments(), 'T03');
  const saved = structuredClone(original);
  const before = domain.view(original, desk);
  const c = candidate(original);
  assert.equal(c.eligible, false);
  assert.equal(c.decision, 'ineligible');
  assert.equal(c.travel.outbound.relatedTaskId, 'T03');
  assert.equal(c.travel.outbound.from, 'A01');
  assert.equal(c.travel.outbound.to, 'B02');
  assert.equal(c.travel.outbound.routeMinutes, 15);
  assert.equal(c.travel.outbound.departAt, instant('09:45'));
  assert.equal(c.travel.outbound.earliestArrivalAt, instant('10:00'));
  assert.equal(c.travel.outbound.deadlineAt, instant('09:55'));
  assert.equal(c.travel.outbound.slackMinutes, -5);
  assert.equal(c.travel.outbound.status, 'late');
  assert.match(c.reasons.join('；'), /T03.+不足5分钟/);
  assert.throws(() => assign(original, 'T01'), /不能定派.+T03.+不足5分钟/);
  assert.deepEqual(original, saved);
  assert.deepEqual(employees(original, 'T03'), ['P01']);
  assert.deepEqual(employees(original, 'T01'), []);
  assert.equal(gap(original, 'T01'), 1);
  assert.equal(gap(original, 'T03'), 0);
  assert.deepEqual(domain.view(original, desk).summary, before.summary);
  return '09:45离开＋15分钟=10:00，晚于既有T03最迟09:55五分钟；禁止插单，T03仍为P01，原缺额及业务记录保持。';
}

function verifyExactArrival() {
  const state = stateWithAppointments();
  task(state, 'T01').end = clock('09:40');
  const original = assign(state, 'T03');
  const c = candidate(original);
  assert.equal(c.eligible, true);
  assert.equal(c.travel.outbound.earliestArrivalAt, instant('09:55'));
  assert.equal(c.travel.outbound.deadlineAt, instant('09:55'));
  assert.equal(c.travel.outbound.slackMinutes, 0);
  assert.equal(c.travel.outbound.status, 'onTime');
  const committed = assign(original, 'T01');
  assert.equal(domain.validate(committed), true);
  assert.deepEqual(employees(committed, 'T01'), ['P01']);
  assert.deepEqual(employees(committed, 'T03'), ['P01']);
  assert.equal(committed.history.filter((event) => event.type === 'review').length, 0);
  return '插单09:40完工，09:55恰好抵达B机位，两项各保留一名已派人员，余量为零。';
}

function verifyPositiveSlack() {
  const state = stateWithAppointments();
  const inserted = task(state, 'T01');
  inserted.end = clock('09:33');
  const original = assign(state, 'T03');
  const c = candidate(original);
  assert.equal(c.eligible, true);
  assert.equal(c.travel.inbound.from, 'A01');
  assert.equal(c.travel.inbound.to, 'A01');
  assert.equal(c.travel.inbound.routeMinutes, 0);
  assert.equal(c.travel.inbound.departAt, instant('08:00'));
  assert.equal(c.travel.inbound.deadlineAt, instant('09:20'));
  assert.equal(c.travel.inbound.slackMinutes, 80);
  assert.equal(c.travel.outbound.relatedTaskId, 'T03');
  assert.equal(c.travel.outbound.earliestArrivalAt, instant('09:48'));
  assert.equal(c.travel.outbound.slackMinutes, 7);
  assert.deepEqual(employees(original, 'T01'), []);
  return '推荐同时返回来程余量80分钟、去程最早09:48到位及7分钟余量。查看依据不占名额。';
}

function verifyMissingRoute() {
  const state = stateWithAppointments();
  const booked = task(state, 'T03');
  booked.stand = 'A01';
  const original = assign(state, 'T03');
  task(original, 'T01').stand = 'B02';
  original.routes = original.routes.filter((row) => row.from !== 'B02' || row.to !== 'A01');
  const c = candidate(original);
  assert.equal(c.eligible, false);
  assert.equal(c.decision, 'pending');
  assert.equal(c.travel.inbound.routeMinutes, 15);
  assert.equal(c.travel.outbound.routeMinutes, null);
  assert.equal(c.travel.outbound.slackMinutes, null);
  assert.equal(c.travel.outbound.status, 'unknown');
  assert.throws(() => assign(original, 'T01'), /后段.+通行用时待核/);
  assert.deepEqual(employees(original, 'T03'), ['P01']);
  return '去程B→A缺失时保留待核；已知的A→B用时不会替代反向路线。';
}

function verifyUnknownDeadlines() {
  const state = oneJob();
  const item = task(state, 'T01');
  delete item.latestArrival;
  delete item.latestEnd;
  delete item.missingLimitPolicy;
  let c = candidate(state);
  assert.equal(c.decision, 'pending');
  assert.match(c.reasons.join('；'), /最晚到位时限待核/);
  assert.match(c.reasons.join('；'), /最晚完成时限待核/);
  assert.equal(c.travel.inbound.deadlineAt, null);
  assert.equal(c.travel.inbound.slackMinutes, null);
  assert.throws(() => assign(state, 'T01'), /时限待核/);
  const resolved = revise(state, {
    latestArrival: clock('09:18'),
    missingLimitPolicy: { arrival: 'unknown', completion: 'notApplicable' }
  });
  c = candidate(resolved);
  assert.equal(c.eligible, true);
  assert.equal(c.travel.inbound.deadlineAt, instant('09:18'));
  const displayed = task(domain.view(resolved, desk), 'T01').timeLimits;
  assert.equal(displayed.arrival.state, 'specified');
  assert.equal(displayed.completion.state, 'notApplicable');
  assert.deepEqual(employees(assign(resolved, 'T01'), 'T01'), ['P01']);
  return '两个空时限均待核；明确09:18到位、人工确认无独立完工上限后方可正式派工。';
}

function verifyIndependentLimitStates() {
  let state = oneJob();
  state = revise(state, {
    latestArrival: null,
    latestEnd: clock('09:44'),
    missingLimitPolicy: { arrival: 'notApplicable', completion: 'unknown' }
  });
  const rejected = candidate(state);
  assert.equal(rejected.decision, 'ineligible');
  assert.match(rejected.reasons.join('；'), /晚于最晚完成/);
  assert.equal(rejected.travel.inbound.deadlineAt, instant('09:20'));
  const exact = revise(state, { latestEnd: clock('09:45') });
  assert.equal(candidate(exact).eligible, true);
  const unknownAgain = revise(exact, { latestEnd: null });
  assert.equal(candidate(unknownAgain).decision, 'pending');
  assert.ok(candidate(unknownAgain).reasons.includes('最晚完成时限待核'));
  return '到位不设额外限制时仍需赶上09:20开工；完工上限09:44拒绝、09:45允许、撤掉时刻后恢复待核。';
}

function verifyLegacyBookings() {
  const state = assign(oneJob(), 'T01');
  const legacy = task(state, 'T01');
  delete legacy.latestArrival;
  delete legacy.missingLimitPolicy;
  assert.equal(domain.validate(state, { recorded: true }), true);
  assert.throws(() => domain.validate(state), /时限待核/);
  const projection = task(domain.view(state, desk), 'T01');
  assert.ok(projection.warnings.includes('最晚到位时限待核'));
  assert.deepEqual(employees(state, 'T01'), ['P01']);
  assert.equal(candidate(state, 'T01', 'P02').decision, 'pending');
  assert.throws(
    () =>
      command(state, {
        type: 'assign',
        taskId: 'T01',
        role: loading,
        staffId: 'P02',
        replaceStaffId: 'P01',
        reason: '考试换班'
      }),
    /时限待核/
  );
  const reviewed = revise(state, {
    latestArrival: clock('09:18'),
    latestEnd: clock('09:49')
  });
  assert.equal(domain.validate(reviewed), true);
  assert.deepEqual(employees(reviewed, 'T01'), ['P01']);
  return '旧库仍保留P01占位，并标记两项时限需核实。新导入和新增换派会被拒；补录明确时限后恢复正常。';
}

function verifyRoleGrowth() {
  const original = assign(oneJob(), 'T01');
  const grown = revise(original, {
    needs: { [loading]: 2, [supervisor]: 1 }
  });
  const row = task(domain.view(grown, desk), 'T01');
  assert.deepEqual(row.gaps, { [loading]: 1, [supervisor]: 1 });
  assert.deepEqual(employees(grown, 'T01'), ['P01']);
  assert.match(grown.history.at(-1).detail, /装卸 1→2/);
  assert.match(grown.history.at(-1).detail, /监装 0→1/);
  const afterSecond = assign(grown, 'T01', 'P04', loading);
  const full = assign(afterSecond, 'T01', 'P02', supervisor);
  assert.deepEqual(task(domain.view(full, desk), 'T01').gaps, {
    [loading]: 0,
    [supervisor]: 0
  });
  return '一名装卸已派时增为两名装卸加一名监装，原人保留；各缺一人，分别落实后两类缺口都归零。';
}

function verifyRoleReduction() {
  let state = oneJob();
  state = revise(state, { needs: { [loading]: 2 } });
  state = assign(state, 'T01', 'P01');
  state = assign(state, 'T01', 'P02');
  const before = structuredClone(state);
  assert.throws(() => revise(state, { needs: { [loading]: 1 } }), /先明确撤回/);
  assert.throws(() => revise(state, { needs: { [supervisor]: 1 } }), /先明确撤回/);
  assert.deepEqual(state, before);
  const released = command(state, {
    type: 'unassign',
    taskId: 'T01',
    role: loading,
    staffId: 'P02',
    reason: '确认减少装卸一人'
  });
  const reduced = revise(released, { needs: { [loading]: 1 } });
  assert.deepEqual(employees(reduced, 'T01'), ['P01']);
  assert.equal(gap(reduced, 'T01'), 0);
  return '不能通过改人数挤掉已派人员；明确撤回P02后可将需求降至一人，P01始终有效。';
}

function verifyWorkingFacts() {
  const state = assign(oneJob(), 'T01');
  const arrived = command(
    state,
    {
      type: 'progress',
      taskId: 'T01',
      staffId: 'P01',
      action: 'arrive'
    },
    '09:18'
  );
  const working = command(
    arrived,
    {
      type: 'progress',
      taskId: 'T01',
      staffId: 'P01',
      action: 'start'
    },
    '09:20'
  );
  const facts = structuredClone(task(working, 'T01'));
  assert.equal(facts.status, 'running');
  assert.throws(() => revise(working, { needs: { [loading]: 2 } }), /未开工作业/);
  assert.deepEqual(task(working, 'T01'), facts);
  return '已经现场到齐并开工时，调整岗位人数被拒；原名额、到场事实与开工时间完全保留。';
}

function verifyUnrelatedPerson() {
  const original = assign(stateWithAppointments(), 'T03', 'P01');
  const oldB = structuredClone(task(original, 'T03').assignments);
  const alternative = candidate(original, 'T01', 'P02');
  assert.equal(alternative.eligible, true);
  assert.equal(alternative.travel.outbound, null);
  const assigned = assign(original, 'T01', 'P02');
  assert.deepEqual(task(assigned, 'T03').assignments, oldB);
  assert.deepEqual(employees(assigned, 'T01'), ['P02']);
  assert.equal(domain.validate(assigned), true);
  return '无冲突的P02仍能承担插单，既有T03上的P01及确认时间保持原值。';
}

function revisePerson(state, person, changes, at = '08:30') {
  return command(
    state,
    {
      type: 'reviseStaff',
      staffId: person,
      changes,
      reason: '当班负责人核实更新条件'
    },
    at
  );
}

function verifyExpiryCorrection() {
  let state = stateWithAppointments();
  const first = task(state, 'T01');
  first.end = clock('09:30');
  first.needs = { [loading]: 2 };
  state = assign(state, 'T01', 'P01');
  state = assign(state, 'T01', 'P02');
  state = assign(state, 'T03', 'P01');
  const original = structuredClone(state);
  const skill = { role: loading, from: clock('08:00'), to: clock('09:30') };
  const next = revisePerson(state, 'P01', { skills: [skill], skillStatus: 'confirmed' });
  assert.equal(domain.validate(next), true);
  assert.deepEqual(task(next, 'T01').assignments, task(original, 'T01').assignments);
  assert.deepEqual(employees(next, 'T03'), []);
  assert.equal(gap(next, 'T03'), 1);
  const history = next.history.filter((x) => x.type === 'review' && x.staffId === 'P01');
  assert.deepEqual(
    history.map((x) => x.taskId),
    ['T03']
  );
  assert.ok(
    next.history.some((x) => x.type === 'assign' && x.staffId === 'P01' && x.taskId === 'T03')
  );
  const evidence = next.history.find((x) => x.type === 'reviseStaff').evidence;
  assert.deepEqual(evidence.after.skills, [skill]);
  assert.equal(evidence.before.skills[0].to, clock('18:00'));
  assert.deepEqual(state, original);
  const last = revisePerson(next, 'P01', { availableTo: clock('09:29') }, '08:35');
  assert.deepEqual(employees(last, 'T01'), ['P02']);
  assert.equal(gap(last, 'T01'), 1);
  return '资格缩至09:30后，恰于09:30结束的原席位保留，后项转待补；可用终点再缩至09:29时只移除P01，原确认与两次修订可追溯。';
}

function verifyUnknownPersonnelConditions() {
  const state = oneJob();
  delete state.staff[0].present;
  assert.equal(candidate(state).decision, 'pending');
  assert.throws(() => assign(state, 'T01'), /到岗待核/);
  let next = revisePerson(state, 'P01', { present: true, skillStatus: 'unknown' });
  assert.equal(candidate(next).decision, 'pending');
  assert.equal(candidate(next).qualification.covered, null);
  next = revisePerson(next, 'P01', { skills: [], skillStatus: 'confirmed' }, '08:31');
  assert.equal(candidate(next).decision, 'ineligible');
  next = revisePerson(
    next,
    'P01',
    {
      skills: [{ role: loading, from: clock('08:00'), to: clock('18:00') }],
      availabilityStatus: 'unknown'
    },
    '08:32'
  );
  assert.equal(candidate(next).decision, 'pending');
  assert.equal(candidate(next).travel.inbound.earliestArrivalAt, null);
  assert.throws(() => revisePerson(next, 'P01', { present: false }, '08:20'), /较新确认/);
  next = revisePerson(next, 'P01', { availabilityStatus: 'confirmed' }, '08:33');
  assert.equal(candidate(next).eligible, true);
  return '未报到、未核实资质、未核实时段均待核；已核实没有所需岗位资格明确不可派。补齐后可派，过期修订被拒绝。';
}

function verifyFlightDeadlineShift() {
  const state = stateWithAppointments();
  const old = task(state, 'T03');
  const flight = state.flights.find((x) => x.id === old.flightId);
  const shift = (delta, at) =>
    domain.apply(
      state,
      {
        type: 'changeFlight',
        flightId: flight.id,
        at: clock(at),
        scheduledAt: new Date(Date.parse(flight.scheduledAt) + delta * 60000).toISOString()
      },
      desk
    );
  const originalArrival = Date.parse(old.latestArrival);
  for (const delta of [-10, 12]) {
    const changed = shift(delta, '08:35');
    const amended = task(changed, old.id);
    assert.equal(Date.parse(amended.latestArrival), originalArrival + delta * 60000);
    assert.equal(Date.parse(amended.start), Date.parse(old.start) + delta * 60000);
    assert.equal(Date.parse(amended.end), Date.parse(old.end) + delta * 60000);
    assert.deepEqual(task(changed, 'T01').start, task(state, 'T01').start);
  }
  let chosen = assign(state, 'T03');
  const early = domain.apply(
    chosen,
    {
      type: 'changeFlight',
      flightId: flight.id,
      at: clock('08:40'),
      scheduledAt: new Date(Date.parse(flight.scheduledAt) - 10 * 60000).toISOString()
    },
    desk
  );
  assert.equal(candidate(early).travel.outbound.slackMinutes, -15);
  assert.throws(
    () =>
      domain.apply(
        early,
        {
          type: 'changeFlight',
          flightId: flight.id,
          at: clock('08:40'),
          scheduledAt: new Date(Date.parse(flight.scheduledAt) + 15 * 60000).toISOString()
        },
        desk
      ),
    /须核实先后/
  );
  const later = domain.apply(
    chosen,
    {
      type: 'changeFlight',
      flightId: flight.id,
      at: clock('08:41'),
      scheduledAt: new Date(Date.parse(flight.scheduledAt) + 12 * 60000).toISOString()
    },
    desk
  );
  assert.equal(candidate(later).travel.outbound.slackMinutes, 7);
  assert.equal(candidate(later).eligible, true);
  return '航班提前10分钟时后项09:55到位同步变为09:45，插单不足15分钟；延后12分钟则余量7分钟。无关航段的窗口保持。';
}

function cancelFlight(state, flightId, at = '10:15') {
  return command(state, { type: 'cancelFlight', flightId, reason: '航段后续保障撤销' }, at);
}

function verifyFlightWithdrawal() {
  let state = stateWithAppointments();
  const original = task(state, 'T01');
  const inWork = structuredClone(original);
  inWork.id = 'A-WORK';
  inWork.occurrence = '第二次';
  inWork.name = '现场收尾';
  const finished = structuredClone(original);
  finished.id = 'A-DONE';
  finished.name = '已完短项';
  finished.start = clock('08:30');
  finished.end = clock('08:40');
  finished.latestArrival = clock('08:30');
  const shared = structuredClone(original);
  shared.id = 'A-SHARED';
  shared.name = '相邻行程共用';
  shared.linkedFlightIds = ['F02'];
  state.tasks.push(inWork, finished, shared);
  state = assign(state, 'A-WORK', 'P01');
  state = assign(state, 'A-DONE', 'P02');
  state = assign(state, 'A-SHARED', 'P04');
  function progress(taskId, staffId, action, at) {
    state = command(state, { type: 'progress', taskId, staffId, action }, at);
  }
  progress('A-DONE', 'P02', 'arrive', '08:30');
  progress('A-DONE', 'P02', 'start', '08:30');
  progress('A-DONE', 'P02', 'finish', '08:40');
  progress('A-WORK', 'P01', 'arrive', '09:20');
  progress('A-WORK', 'P01', 'start', '09:20');
  const previousFinished = structuredClone(task(state, 'A-DONE'));
  const sharedSeat = structuredClone(task(state, 'A-SHARED').assignments);
  const first = cancelFlight(state, 'F01', '09:25');
  assert.equal(task(first, 'T01').status, 'cancelled');
  assert.equal(task(first, 'A-WORK').status, 'closing');
  assert.equal(task(first, 'A-WORK').actualStart, clock('09:20'));
  assert.deepEqual(task(first, 'A-DONE'), previousFinished);
  assert.deepEqual(task(first, 'A-SHARED').assignments, sharedSeat);
  assert.equal(task(first, 'A-SHARED').status, 'planned');
  assert.equal(task(first, 'T03').status, 'planned');
  assert.deepEqual(first.flights.find((f) => f.id === 'F01').cancellation.shared, ['A-SHARED']);
  assert.deepEqual(cancelFlight(first, 'F01', '09:25'), first);
  const resumed = command(
    first,
    {
      type: 'addTask',
      task: {
        id: 'A-NEW-SHARED',
        flightId: 'F01',
        linkedFlightIds: ['F02'],
        name: '重新核实的后续工作',
        occurrence: '另行恢复',
        stand: 'A01',
        start: clock('10:45'),
        end: clock('11:00'),
        missingLimitPolicy: { arrival: 'notApplicable', completion: 'notApplicable' },
        owner: '调度',
        needs: { [loading]: 1 }
      }
    },
    '09:26'
  );
  const both = cancelFlight(resumed, 'F02', '09:27');
  assert.equal(task(both, 'A-SHARED').status, 'cancelled');
  assert.equal(task(both, 'A-NEW-SHARED').status, 'planned');
  assert.deepEqual(task(both, 'A-SHARED').linkedFlightIds, ['F02']);
  assert.equal(domain.validate(both), true);
  return '整航段撤销时，待办转撤销、在办转收尾、完工事实逐项保留。仍服务另一航段的共用作业保持，最后一个航段撤销后才处置；相同通知不会重复计数。';
}

const scenarios = [
  ['A01', 'FR-04、FR-05', '插单晚5分钟时守住既有分工', verifyLateInsertion],
  ['A02', 'FR-04', '恰好到位的插单可以确认', verifyExactArrival],
  ['A03', 'FR-04、FR-05', '可派人选列出来程和去程的余量', verifyPositiveSlack],
  ['A04', 'FR-04', '方向资料不全时保留待核', verifyMissingRoute],
  ['A05', 'FR-02', '未知与不适用分别办理', verifyUnknownDeadlines],
  ['A06', 'FR-02', '到位与完工上限分别判定', verifyIndependentLimitStates],
  ['A07', 'FR-02、FR-05', '存量账务和新增分工的时限核实', verifyLegacyBookings],
  ['A08', 'FR-02、FR-06', '增加已有岗位人数并补专业岗位', verifyRoleGrowth],
  ['A09', 'FR-02、FR-05', '下调人数保留已派人员', verifyRoleReduction],
  ['A10', 'FR-02、FR-07', '开工后保全原岗位事实', verifyWorkingFacts],
  ['A11', 'FR-04、FR-05', '冲突仅影响有关人员', verifyUnrelatedPerson],
  ['A12', 'FR-03、FR-06', '精确修订人员资格及可用时段', verifyExpiryCorrection],
  ['A13', 'FR-03、FR-05', '未知与经核实无资格分别处置', verifyUnknownPersonnelConditions],
  ['A14', 'FR-04、FR-08', '提前及延后的航班同步重核最晚到位', verifyFlightDeadlineShift],
  ['A15', 'FR-07、FR-11', '整航段撤销区分在办、完成、共用和无关作业', verifyFlightWithdrawal]
];

function runAssignmentScenarios() {
  return scenarios.map(([id, requirements, name, verify]) => ({
    id,
    requirements,
    name,
    observed: verify(),
    passed: true,
    result: 'PASS'
  }));
}

module.exports = { scenarios, runAssignmentScenarios, stateWithAppointments };
