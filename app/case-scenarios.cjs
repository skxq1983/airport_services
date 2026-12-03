'use strict';

const assert = require('node:assert/strict');
const domain = require('./domain.cjs');
const fixture = require('./demo.json');

const desk = { id: '值班调度甲', role: 'dispatcher' };
const nextDesk = { id: '接班调度乙', role: 'dispatcher' };
const supervisor = { id: '值班主管', role: 'supervisor' };
const role = '装卸';

function at(hm) {
  return '2026-12-02T' + hm + ':00+08:00';
}
function crew(staffId) {
  return { id: '现场-' + staffId, role: 'crew', staffId };
}
function base(count = 1) {
  const state = structuredClone(fixture);
  state.tasks[0].needs = { [role]: count };
  state.tasks[0].owner = desk.id;
  return state;
}
function act(state, clock, command, actor = desk) {
  return domain.apply(state, { ...command, at: at(clock) }, actor);
}
function check(state) {
  assert.equal(domain.validate(state, { recorded: true }), true);
}
function task(state, id = 'T01') {
  const found = state.tasks.find((row) => row.id === id);
  assert.ok(found, '场景作业应存在 ' + id);
  return found;
}
function schedule(state, clock, staffId, extra = {}) {
  return act(state, clock, { type: 'assign', taskId: 'T01', role, staffId, ...extra });
}
function feedback(state, clock, action, id = 'P01') {
  return act(state, clock, { type: 'progress', taskId: 'T01', action, staffId: id }, crew(id));
}
function started() {
  let state = schedule(base(), '08:10', 'P01');
  state = feedback(state, '09:59', 'arrive');
  state = feedback(state, '10:00', 'start');
  return state;
}
function notice(state, clock, request) {
  return act(state, clock, {
    type: 'registerNotice',
    noticeId: '来电-01',
    number: '演示101',
    note: '地面席口头通报拟换位，运行日待回拨',
    stand: 'B02',
    ...request
  });
}
function clarify(state, clock, extra = {}, actor = desk) {
  return act(
    state,
    clock,
    {
      type: 'resolveNotice',
      noticeId: '来电-01',
      flightId: 'F01',
      reason: '值班席回拨确认航段与运行日',
      ...extra
    },
    actor
  );
}
function noticeQueue() {
  let state = base();
  const other = {
    ...state.flights[0],
    id: 'F-翌日',
    date: '2026-12-03',
    scheduledAt: '2026-12-03T10:00:00+08:00'
  };
  state = act(state, '08:01', { type: 'upsertFlight', flight: other });
  state = schedule(state, '08:05', 'P01');
  const originalAssignments = structuredClone(task(state).assignments);
  const beforeTasks = structuredClone(state.tasks);
  state = notice(state, '08:06');
  assert.deepEqual(state.tasks, beforeTasks);
  const queue = domain.view(state, desk).notices;
  assert.deepEqual(queue[0].candidateFlightIds, ['F01', 'F-翌日']);
  assert.ok(queue[0].needsClarification.includes('运行日期'));
  assert.equal(queue[0].status, 'pending');
  const duplicate = notice(state, '08:07');
  assert.deepEqual(duplicate, state);
  assert.throws(() => notice(state, '08:07', { stand: 'C03' }), /内容不同/);
  assert.throws(() => clarify(state, '08:10'), /先认领/);
  state = act(state, '08:08', { type: 'claimNotice', noticeId: '来电-01' });
  assert.equal(state.notices[0].owner, desk.id);
  assert.throws(() => clarify(state, '08:10', {}, nextDesk), /权限/);
  assert.throws(() => clarify(state, '08:10', { flightId: 'F02' }), /不符合/);
  state = clarify(state, '08:10', { flightId: other.id });
  assert.equal(state.flights.find((f) => f.id === other.id).stand, 'B02');
  assert.equal(state.flights[0].stand, 'A01');
  assert.deepEqual(task(state).assignments, originalAssignments);
  assert.equal(state.tasks.length, beforeTasks.length);
  assert.deepEqual(clarify(state, '08:12', { flightId: other.id }), state);
  assert.deepEqual(domain.view(state, crew('P01')).notices, []);
  check(state);
  return {
    candidates: queue[0].candidateFlightIds,
    linkedFlight: state.notices[0].flightId,
    unresolvedAtReceipt: queue[0].status,
    unaffectedTask: task(state).id,
    unaffectedStaff: task(state).assignments[0].staffId,
    tasksBefore: beforeTasks.length,
    tasksAfter: state.tasks.length
  };
}
function staleNotice() {
  let state = notice(base(), '08:04');
  state = act(state, '08:05', { type: 'claimNotice', noticeId: '来电-01' });
  state = act(state, '08:10', { type: 'changeFlight', flightId: 'F01', stand: 'C03' });
  assert.throws(() => clarify(state, '08:12'), /较早航班通知/);
  assert.equal(state.notices[0].status, 'claimed');
  const resolution = { disposition: 'superseded', reason: '与机坪复核，后续通知已代替本次来电' };
  state = clarify(state, '08:13', resolution);
  assert.equal(state.notices[0].disposition, 'superseded');
  assert.equal(state.flights[0].stand, 'C03');
  assert.deepEqual(clarify(state, '08:14', resolution), state);
  assert.throws(() => clarify(state, '08:15'), /其他方式/);
  check(state);
  return {
    newerStand: state.flights[0].stand,
    disposition: state.notices[0].disposition,
    status: state.notices[0].status
  };
}
function unmatchedNotice() {
  let state = notice(base(), '08:02', {
    number: '补录航班',
    direction: 'departure',
    date: '2026-12-02'
  });
  let row = domain.view(state, desk).notices[0];
  assert.deepEqual(row.candidateFlightIds, []);
  assert.equal(row.status, 'pending');
  state = act(state, '08:03', { type: 'claimNotice', noticeId: row.id });
  assert.throws(() => clarify(state, '08:04'), /不符合/);
  assert.throws(
    () => act(state, '08:05', { type: 'claimNotice', noticeId: row.id, owner: nextDesk.id }),
    /依据/
  );
  state = act(
    state,
    '08:05',
    { type: 'claimNotice', noticeId: row.id, owner: nextDesk.id, reason: '转进港协调席核实' },
    supervisor
  );
  const added = { ...state.flights[1], id: '补录段', number: '补录航班' };
  state = act(state, '08:08', { type: 'upsertFlight', flight: added });
  row = domain.view(state, desk).notices[0];
  assert.deepEqual(row.candidateFlightIds, [added.id]);
  state = clarify(state, '08:10', { flightId: added.id }, nextDesk);
  check(state);
  return { owner: row.owner, laterMatched: added.id, queueStatus: state.notices[0].status };
}
function gapReview(state, time, due, overrides = {}) {
  return act(state, time, {
    type: 'reviewGap',
    taskId: 'T01',
    role,
    owner: nextDesk.id,
    note: '第二名装卸员待班长确认',
    nextContactAt: at(due),
    ...overrides
  });
}
function followup(state, clock) {
  const line = task(domain.view(state, desk, { reviewAt: at(clock) })).gapFollowups.find(
    (r) => r.role === role
  );
  assert.ok(line);
  return line;
}
function gapRounds() {
  let state = schedule(base(2), '08:15', 'P01');
  state = gapReview(state, '08:16', '08:30');
  assert.deepEqual(gapReview(state, '08:16', '08:30'), state);
  const beforeDeadline = followup(state, '08:29');
  const atDeadline = followup(state, '08:30');
  assert.equal(beforeDeadline.status, 'scheduled');
  assert.equal(atDeadline.status, 'due');
  assert.equal(atDeadline.owner, nextDesk.id);
  assert.equal(atDeadline.missing, 1);
  assert.equal(atDeadline.contacts.length, 1);
  assert.equal(task(state).assignments.length, 1);
  assert.throws(() => gapReview(state, '08:32', '08:30'), /晚于/);
  state = gapReview(state, '08:33', '08:48', { note: '已联系后备员，等待到岗' });
  assert.equal(followup(state, '08:34').contacts.length, 2);
  state = schedule(state, '08:39', 'P02');
  const filled = followup(state, '08:50');
  assert.equal(filled.status, 'filled');
  assert.equal(filled.missing, 0);
  assert.equal(filled.nextContactAt, null);
  assert.equal(filled.lastConfirmedAt, at('08:39'));
  assert.throws(() => gapReview(state, '08:40', '08:50'), /没有未补/);
  state = act(state, '08:41', {
    type: 'unassign',
    taskId: 'T01',
    role,
    staffId: 'P02',
    reason: '由机坪席派去其他现场'
  });
  const reopened = followup(state, '08:41');
  assert.equal(reopened.status, 'due');
  assert.equal(reopened.contacts.length, 2);
  assert.equal(reopened.lastConfirmedAt, at('08:39'));
  assert.equal(task(state).assignments[0].staffId, 'P01');
  check(state);
  return {
    justBeforeDeadline: beforeDeadline.status,
    atDeadline: atDeadline.status,
    contacts: reopened.contacts.length,
    lastSeatConfirmation: filled.lastConfirmedAt,
    reopenedMissing: reopened.missing
  };
}
function gapRetarget() {
  let state = gapReview(base(2), '08:10', '08:25', { owner: desk.id });
  const offer = {
    type: 'offerHandover',
    taskId: 'T01',
    kind: 'gap',
    to: '误选席位',
    nextCheckAt: at('08:25')
  };
  state = act(state, '08:12', offer);
  assert.equal(task(state).owner, desk.id);
  assert.throws(() => act(state, '08:13', { ...offer, to: nextDesk.id }), /原因/);
  state = act(state, '08:14', {
    ...offer,
    to: nextDesk.id,
    reason: '排班表确认晚班负责人',
    nextCheckAt: at('08:35')
  });
  const accept = { type: 'acceptHandover', taskId: 'T01', kind: 'gap' };
  assert.throws(() => act(state, '08:15', accept, { id: '误选席位', role: 'dispatcher' }), /权限/);
  assert.equal(followup(state, '08:15').owner, desk.id);
  state = act(state, '08:16', accept, nextDesk);
  const row = followup(state, '08:35');
  assert.equal(row.owner, nextDesk.id);
  assert.equal(row.nextContactAt, at('08:35'));
  assert.equal(row.status, 'due');
  assert.equal(row.missing, 2);
  assert.match(
    state.history.find((h) => h.detail.includes('撤回原拟接手人')).detail,
    /排班表确认晚班负责人/
  );
  check(state);
  return {
    oldTargetBlocked: true,
    currentOwner: row.owner,
    nextContactAt: row.nextContactAt,
    remainingSeats: row.missing
  };
}
function activeNotice() {
  return act(started(), '10:04', { type: 'changeFlight', flightId: 'F01', stand: 'B02' });
}
function move(state, time = '10:20', overrides = {}) {
  return act(state, time, {
    type: 'relocateTask',
    taskId: 'T01',
    stand: 'B02',
    departAt: at('10:05'),
    until: at('10:35'),
    completedWork: '完成原位前舱卸载',
    remainingWork: '转场后完成后舱卸载与核对',
    ...overrides
  });
}
function activeRelocation() {
  let state = activeNotice();
  const originalStart = task(state).actualStart;
  const originalFeedback = structuredClone(task(state).feedback);
  assert.equal(task(state).pendingSiteChange.toStand, 'B02');
  assert.equal(task(state).actualStand, 'A01');
  assert.equal(task(state).worked?.length || 0, 0);
  const badState = structuredClone(state);
  badState.routes = badState.routes.filter((r) => !(r.from === 'A01' && r.to === 'B02'));
  assert.throws(() => move(badState), /通行时间待核/);
  assert.throws(() => move(state, '10:19'), /最早可于/);
  assert.throws(() => move(state, '10:20', { stand: 'C03' }), /有效机位/);
  assert.throws(() => move(state, '10:20', { departAt: at('10:03') }), /早于改位通知/);
  assert.deepEqual(
    task(state).assignments.map((seat) => seat.staffId),
    ['P01']
  );
  assert.deepEqual(task(state).feedback, originalFeedback);
  state = move(state);
  const moved = task(state);
  assert.equal(moved.actualStart, originalStart);
  assert.equal(moved.actualStand, 'B02');
  assert.equal(moved.stand, 'B02');
  assert.equal(moved.pendingSiteChange, undefined);
  assert.equal(moved.assignments[0].staffId, 'P01');
  assert.equal(moved.assignments[0].takeoverAt, at('10:20'));
  assert.deepEqual(
    moved.worked.map((r) => [r.kind, r.stand, r.from, r.to]),
    [
      ['work', 'A01', at('10:00'), at('10:05')],
      ['travel', 'B02', at('10:05'), at('10:20')]
    ]
  );
  assert.equal(moved.siteMoves[0].remainingWork, '转场后完成后舱卸载与核对');
  assert.deepEqual(move(state), state);
  assert.throws(() => move(state, '10:20', { until: at('10:36') }), /记录不一致/);
  state = feedback(state, '10:35', 'finish');
  assert.equal(task(state).actualEnd, at('10:35'));
  check(state);
  return {
    source: moved.worked[0],
    transit: moved.worked[1],
    newStand: moved.actualStand,
    originalStart,
    finished: task(state).actualEnd
  };
}
function retainActualSite() {
  let state = activeNotice();
  const command = {
    type: 'confirmWorkSite',
    taskId: 'T01',
    reason: '现场确认货物仍在原位，需要原位清点'
  };
  state = act(state, '10:06', command);
  const original = task(state);
  assert.equal(original.actualStand, 'A01');
  assert.equal(original.pendingSiteChange, undefined);
  assert.equal(original.siteDecisions[0].notice.toStand, 'B02');
  assert.equal(original.siteMoves, undefined);
  assert.equal(original.actualStart, at('10:00'));
  const former = structuredClone(original.siteDecisions[0]);
  state = act(state, '10:07', { type: 'changeFlight', flightId: 'F01', stand: 'C03' });
  assert.equal(task(state).pendingSiteChange.toStand, 'C03');
  assert.equal(task(state).actualStand, 'A01');
  state = act(state, '10:08', { ...command, reason: '第二次通知亦已与原现场核实' });
  state = feedback(state, '10:11', 'finish');
  assert.deepEqual(task(state).siteDecisions[0], former);
  check(state);
  return {
    kept: original.actualStand,
    reportedStand: former.notice.toStand,
    decision: former.reason,
    originalStart: original.actualStart
  };
}
function moveHonoursLaterWork() {
  let state = started();
  const other = task(state, 'T03');
  other.start = at('10:49');
  other.end = at('11:00');
  other.stand = 'A01';
  other.needs = { [role]: 1 };
  other.latestArrival = at('10:49');
  state = act(state, '10:02', { type: 'assign', taskId: other.id, role, staffId: 'P01' });
  state = act(state, '10:04', { type: 'changeFlight', flightId: 'F01', stand: 'B02' });
  assert.throws(() => move(state), /无法接续|接续影响/);
  assert.deepEqual(
    task(state, 'T03').assignments.map((s) => s.staffId),
    ['P01']
  );
  assert.equal(task(state).actualStand, 'A01');
  assert.equal(task(state).worked, undefined);
  state = move(state, '10:20', { until: at('10:34') });
  assert.equal(task(state).actualStand, 'B02');
  assert.deepEqual(
    task(state, 'T03').assignments.map((s) => s.staffId),
    ['P01']
  );
  check(state);
  return {
    refusedWithOneMinuteShortage: true,
    remainingWorkEnds: task(state).end,
    nextAppointment: task(state, 'T03').latestArrival
  };
}
function closingHandover() {
  let state = act(started(), '10:02', {
    type: 'cancel',
    taskId: 'T01',
    reason: '航班计划取消，须清点并移交'
  });
  assert.equal(task(state).status, 'closing');
  const offer = {
    type: 'offerHandover',
    taskId: 'T01',
    kind: 'execution',
    to: 'P02',
    completedWork: '停止搬运并分区',
    remainingWork: '清点尾货后释放人员',
    nextCheckAt: at('10:20')
  };
  state = act(state, '10:03', offer);
  const target = { ...offer, to: 'P04', reason: '原接手人仍在其他现场' };
  assert.throws(() => act(state, '10:04', { ...target, reason: '' }), /原因/);
  state = act(state, '10:05', target);
  assert.deepEqual(
    task(state).assignments.map((s) => s.staffId),
    ['P01']
  );
  const accept = { type: 'acceptHandover', kind: 'execution', taskId: 'T01', until: at('10:24') };
  assert.throws(() => act(state, '10:07', accept, crew('P02')), /权限/);
  state = act(state, '10:08', accept, crew('P04'));
  assert.deepEqual(act(state, '10:08', accept, crew('P04')), state);
  assert.equal(task(state).worked[0].to, at('10:08'));
  assert.equal(task(state).worked[0].completedWork, offer.completedWork);
  assert.equal(task(state).status, 'closing');
  assert.throws(() => feedback(state, '10:14', 'release', 'P01'), /权限/);
  state = feedback(state, '10:22', 'release', 'P04');
  assert.equal(task(state).status, 'cancelled');
  assert.equal(task(state).cancelledAt, at('10:02'));
  assert.equal(task(state).releasedAt, at('10:22'));
  check(state);
  return {
    cancelledAt: task(state).cancelledAt,
    transferAt: task(state).handover.execution.acceptedAt,
    originalStaffEnd: task(state).worked[0].to,
    actualRelease: task(state).releasedAt
  };
}
function shift(state, taskId, scopeShiftId, clock) {
  return act(state, clock, {
    type: 'setTaskShift',
    taskId,
    scopeShiftId,
    reason: '已核对本日值班表'
  });
}
function close(state, clock, id, scope) {
  return act(state, clock, { type: 'closeShift', shiftId: id, scopeShiftId: scope });
}
function perShiftClose() {
  let state = shift(base(), 'T01', '早班', '08:01');
  state = shift(state, 'T02', '晚班', '08:01');
  state = shift(state, 'T03', '晚班', '08:01');
  state = schedule(state, '08:04', 'P02');
  state = schedule(state, '08:06', 'P01', { replaceStaffId: 'P02', reason: '乙员改至后机坪' });
  state = feedback(state, '09:55', 'ack');
  state = feedback(state, '09:59', 'arrive');
  state = feedback(state, '10:00', 'start');
  assert.throws(() => close(state, '10:05', '混合'), /混合班次/);
  state = close(state, '10:05', '早班-初核', '早班');
  const early = structuredClone(state.reports.at(-1));
  assert.equal(early.rows.length, 1);
  assert.equal(early.summary.participantCount, 2);
  assert.equal(early.summary.actualParticipantCount, 1);
  assert.deepEqual(early.rows[0].participantIds, ['P01', 'P02']);
  assert.deepEqual(early.rows[0].actualParticipantIds, ['P01']);
  assert.ok(early.rows[0].nextAction);
  assert.equal(early.rows[0].nextDueAt, at('10:25'));
  const offer = {
    type: 'offerHandover',
    kind: 'execution',
    taskId: 'T01',
    to: 'P04',
    toShiftId: '晚班',
    nextCheckAt: at('10:20'),
    completedWork: '完成前舱',
    remainingWork: '继续后舱'
  };
  state = act(state, '10:06', offer);
  assert.equal(task(state).scopeShiftId, '早班');
  state = act(
    state,
    '10:10',
    { type: 'acceptHandover', kind: 'execution', taskId: 'T01' },
    crew('P04')
  );
  assert.equal(task(state).scopeShiftId, '晚班');
  assert.equal(task(state).shiftArchive[0].row.worked[0].to, at('10:10'));
  state = feedback(state, '10:23', 'finish', 'P04');
  state = close(state, '10:25', '晚班-核算', '晚班');
  const late = state.reports.at(-1);
  assert.equal(late.summary.total, 3);
  assert.equal(late.summary.done, 1);
  assert.equal(late.summary.participantCount, 1);
  assert.equal(late.summary.actualParticipantCount, 1);
  const lateRow = late.rows.find((r) => r.id === 'T01');
  assert.deepEqual(lateRow.actualParticipantIds, ['P04']);
  assert.equal(lateRow.nextDueAt, null);
  assert.equal(lateRow.nextAction, null);
  assert.ok(
    late.rows.filter((r) => r.status === 'planned').every((r) => r.nextAction && r.nextDueAt)
  );
  state = close(state, '10:26', '早班-交出复核', '早班');
  const out = state.reports.at(-1);
  assert.equal(out.summary.done, 0);
  assert.equal(out.rows[0].transferredTo, '晚班');
  assert.deepEqual(out.rows[0].actualParticipantIds, ['P01']);
  assert.deepEqual(state.reports[0], early);
  assert.deepEqual(close(state, '10:26', '早班-交出复核', '早班'), state);
  assert.throws(() => close(state, '10:27', '早班-交出复核', '早班'), /已结算/);
  assert.deepEqual(domain.view(state, crew('P04')).reports, []);
  assert.equal(task(domain.view(state, crew('P04'))).shiftArchive, undefined);
  check(state);
  return {
    early: early.summary,
    outgoing: out.summary,
    incoming: late.summary,
    carriedTask: lateRow.id,
    oldScope: early.scopeShiftId,
    receivingScope: late.scopeShiftId,
    frozenTime: early.asOf
  };
}
function overdueShift() {
  let state = started();
  state = act(state, '10:03', {
    type: 'reviseStaff',
    staffId: 'P01',
    changes: { availableTo: at('10:10') },
    reason: '值班负责人核定原执行人班末可用时刻'
  });
  return act(state, '10:05', {
    type: 'offerHandover',
    taskId: 'T01',
    kind: 'execution',
    to: 'P02',
    nextCheckAt: at('10:12')
  });
}
function escalation(state, clock) {
  return task(domain.view(state, desk, { reviewAt: at(clock) })).handoverEscalation;
}
function coordinate(state, clock, changes = {}, actor = supervisor) {
  return act(
    state,
    clock,
    {
      type: 'coordinateHandover',
      taskId: 'T01',
      owner: 'P03',
      nextCheckAt: at('10:16'),
      reason: '原执行人到班末，临时协调查核现场接手续报',
      ...changes
    },
    actor
  );
}
function overdueNotAccepted() {
  let state = overdueShift();
  assert.equal(escalation(state, '10:09'), null);
  assert.equal(task(domain.view(state, desk)).handoverEscalation, null);
  const issue = escalation(state, '10:10');
  assert.equal(issue.status, 'needsCoordinator');
  assert.equal(issue.availableTo, at('10:10'));
  assert.equal(issue.temporaryOwner, null);
  assert.throws(() => coordinate(state, '10:09'), /尚未接手|仍未接手/);
  assert.throws(() => coordinate(state, '10:10', {}, desk), /权限/);
  assert.throws(() => coordinate(state, '10:10', { owner: 'P01' }), /在岗/);

  state = close(state, '10:10', '班末未协调');
  const frozen = structuredClone(state.reports.at(-1));
  const open = frozen.rows.find((row) => row.id === 'T01');
  assert.equal(open.nextOwner, '值班负责人');
  assert.equal(open.nextDueAt, at('10:10'));
  state = coordinate(state, '10:11');
  const arranged = escalation(state, '10:12');
  assert.equal(arranged.status, 'coordinated');
  assert.equal(arranged.temporaryOwner, 'P03');
  assert.equal(arranged.reviewDue, false);
  assert.equal(escalation(state, '10:16').reviewDue, true);
  assert.deepEqual(coordinate(state, '10:11'), state);
  assert.deepEqual(
    task(state).assignments.map((seat) => seat.staffId),
    ['P01']
  );
  assert.equal(task(state).worked, undefined);
  assert.equal(task(state).handover.execution.acceptedAt, undefined);
  assert.equal(state.staff.find((person) => person.id === 'P01').availableTo, at('10:10'));
  assert.deepEqual(state.reports.at(-1), frozen);

  state = close(state, '10:12', '协调后复核');
  const coordinated = state.reports.at(-1).rows.find((row) => row.id === 'T01');
  assert.equal(coordinated.nextOwner, 'P03');
  assert.equal(coordinated.nextDueAt, at('10:16'));
  assert.equal(coordinated.participantCount, 1);
  state = act(state, '10:13', {
    type: 'offerHandover',
    taskId: 'T01',
    kind: 'execution',
    to: 'P04',
    reason: '原拟接手人仍在其他任务',
    nextCheckAt: at('10:17')
  });
  assert.equal(escalation(state, '10:13').temporaryOwner, 'P03');
  const accept = { type: 'acceptHandover', kind: 'execution', taskId: 'T01' };
  assert.throws(() => act(state, '10:14', accept, crew('P02')), /权限/);
  state = act(state, '10:15', accept, crew('P04'));
  assert.equal(escalation(state, '10:15'), null);
  assert.equal(task(state).worked[0].to, at('10:15'));
  assert.deepEqual(
    task(state).assignments.map((seat) => seat.staffId),
    ['P04']
  );
  assert.deepEqual(state.reports[0], frozen);
  check(state);
  return {
    shiftEnd: issue.availableTo,
    flaggedAt: at('10:10'),
    temporaryOwner: arranged.temporaryOwner,
    nextCheck: arranged.nextCheckAt,
    acceptedAt: task(state).handover.execution.acceptedAt,
    frozenOwner: open.nextOwner,
    beforeAcceptanceParticipants: coordinated.participantCount
  };
}
function unavailableTemporaryOwner() {
  let state = overdueShift();
  const notPresent = structuredClone(state);
  notPresent.staff.find((person) => person.id === 'P03').present = false;
  assert.throws(() => coordinate(notPresent, '10:11'), /在岗/);
  assert.throws(() => coordinate(state, '10:11', { nextCheckAt: at('18:01') }), /在岗/);
  state = coordinate(state, '10:11');
  state = act(state, '10:12', {
    type: 'absence',
    staffId: 'P03',
    from: at('10:12'),
    to: at('10:14')
  });
  assert.equal(escalation(state, '10:12').status, 'needsCoordinator');
  assert.equal(escalation(state, '10:15').status, 'needsCoordinator');
  state = coordinate(state, '10:15', {
    owner: 'P02',
    reason: '前一临时协调人离岗，由在岗人员继续回查',
    nextCheckAt: at('10:20')
  });
  assert.equal(escalation(state, '10:18').temporaryOwner, 'P02');
  assert.equal(task(state).handoverCoordination.length, 2);
  assert.equal(task(state).handover.execution.acceptedAt, undefined);
  assert.deepEqual(
    task(state).assignments.map((seat) => seat.staffId),
    ['P01']
  );
  const crewTask = task(domain.view(state, crew('P02')));
  assert.equal(crewTask.handoverCoordination, undefined);
  check(state);
  return {
    coordinators: task(state).handoverCoordination.map((x) => x.owner),
    executionConfirmed: false
  };
}

function legacyClose() {
  const state = base();
  const summary = { total: 0, done: 0, cancelled: 0, open: 0, gaps: 0 };
  state.reports = [
    {
      id: '老版结算记录',
      asOf: at('07:00'),
      recordedAt: at('07:01'),
      actor: desk.id,
      rows: [],
      summary
    }
  ];
  const old = structuredClone(state.reports[0]);
  const next = close(state, '08:00', '新记录');
  assert.equal(next.reports[1].scopeShiftId, '本班');
  assert.equal(next.reports[1].rows.length, 3);
  assert.deepEqual(next.reports[0], old);
  assert.deepEqual(domain.view(next, desk).shiftScopes, ['本班']);
  check(next);
  return {
    legacySnapshotIntact: true,
    legacyDefaultScope: next.reports[1].scopeShiftId,
    newRows: next.reports[1].rows.length
  };
}

const cases = [
  ['C01', 'FR-01', '同号跨运行日的通知认领、核实、去重', noticeQueue],
  ['C02', 'FR-01', '已失效的早发通知保留依据并销项', staleNotice],
  ['C03', 'FR-01', '先有孤立通知，后有匹配航段并改派核对人', unmatchedNotice],
  ['C04', 'FR-06', '缺口定时回查、二次联系、补齐后再次打开', gapRounds],
  ['C05', 'FR-06、FR-12', '错误拟接手人撤回、到期缺口归接班人', gapRetarget],
  ['C06', 'FR-09、FR-04', '执行中改位保留原段和途中段并校验方向', activeRelocation],
  ['C07', 'FR-09', '现场核实继续原位并留下依据', retainActualSite],
  ['C08', 'FR-04、FR-09', '迁位余项导致后项晚一分钟时保护已派人员', moveHonoursLaterWork],
  ['C09', 'FR-11、FR-12', '收尾执行交接、错投改投与实际释放', closingHandover],
  ['C10', 'FR-12、FR-13', '两班隔离结算、跨班交出、正式和到场人次', perShiftClose],
  ['C11', 'FR-13', '旧库班次缺省归属和已存快照', legacyClose],
  ['C12', 'FR-12、FR-13', '原执行人到班末仍未接手，临时协调和实际接手分别生效', overdueNotAccepted],
  [
    'C13',
    'FR-03、FR-12',
    '临时协调人未到岗、回查超出班次及离岗后重新定责',
    unavailableTemporaryOwner
  ]
];

function runCaseScenarios() {
  return cases.map(([id, requirements, name, run]) => ({
    id,
    requirements,
    name,
    observed: run(),
    passed: true,
    result: 'PASS'
  }));
}

module.exports = { cases, runCaseScenarios };
