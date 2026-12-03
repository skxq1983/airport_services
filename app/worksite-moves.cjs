'use strict';

const active = new Set(['running', 'paused', 'closing']);

function markForReview(task, flightId, fromStand, toStand, at) {
  if (!active.has(task.status)) return;
  const actual = task.actualStand || task.stand;
  if (actual === toStand) {
    delete task.pendingSiteChange;
    return;
  }
  task.pendingSiteChange = {
    flightId,
    fromStand: actual || fromStand || null,
    toStand: toStand || null,
    at
  };
}

function stay(task, command, actor, at, core) {
  core.requireThat(task.pendingSiteChange && active.has(task.status), '没有待核的在办地点变更');
  const reason = core.text(command.reason, '继续原位的核实依据');
  core.requireThat(Date.parse(at) >= Date.parse(task.pendingSiteChange.at), '地点核实早于通知');
  if (!task.siteDecisions) task.siteDecisions = [];
  task.siteDecisions.push({
    at,
    actor: actor.id,
    reason,
    stand: task.actualStand,
    notice: structuredClone(task.pendingSiteChange)
  });
  delete task.pendingSiteChange;
  return '现场确认在 ' + task.actualStand + ' 继续执行，依据 ' + reason;
}

function latestSegmentStart(task, seat) {
  return seat.takeoverAt || task.actualStart;
}

function checkRemainingAssignment(state, task, context, seat, movement, core) {
  const staff = core.lookup(state.staff, seat.staffId, '现场执行人员');
  const { departAt, arriveAt, until, fromStand, toStand } = movement;
  const departure = Date.parse(departAt);
  const arrival = Date.parse(arriveAt);
  const end = Date.parse(until);
  core.requireThat(
    departure >= Date.parse(latestSegmentStart(task, seat)),
    '离开早于人员本段实际开始'
  );
  core.requireThat(
    Date.parse(staff.availableFrom) <= departure && Date.parse(staff.availableTo) >= end,
    '在岗时段未覆盖迁位和剩余工作：' + seat.staffId
  );
  for (const absence of staff.absences) {
    const from = Date.parse(absence.from);
    const to = absence.to ? Date.parse(absence.to) : Infinity;
    core.requireThat(!(from < end && departure < to), '迁位期间人员有缺勤：' + seat.staffId);
  }
  const latestPosition = [...(staff.positions || []), { at: departAt, stand: fromStand }];
  const candidate = { ...staff, positions: latestPosition };
  // Retain external predecessors and the latest completion requirement. The
  // original arrival deadline was satisfied at the first site, before the
  // airport changed the stand. A move has its own observed arrival.
  const remaining = {
    ...task,
    stand: toStand,
    start: arriveAt,
    end: until,
    earliestStart: null,
    latestArrival: task.latestArrival,
    relocations: []
  };
  const reasons = core.feasible(state, remaining, candidate, seat.role, context, {
    start: arrival,
    end
  });
  core.requireThat(
    !reasons.length,
    '余项人员 ' + seat.staffId + ' 无法接续：' + reasons.join('、')
  );
}

function appendSegments(task, seat, move) {
  if (!task.worked) task.worked = [];
  const scope = task.scopeShiftId || '本班';
  const from = latestSegmentStart(task, seat);
  const oldEnd = Date.parse(move.departAt);
  if (Date.parse(from) < oldEnd) {
    task.worked.push({
      kind: 'work',
      scopeShiftId: scope,
      staffId: seat.staffId,
      role: seat.role,
      stand: move.fromStand,
      from,
      to: move.departAt,
      completedWork: move.completedWork
    });
  }
  if (oldEnd < Date.parse(move.arriveAt)) {
    task.worked.push({
      kind: 'travel',
      scopeShiftId: scope,
      staffId: seat.staffId,
      role: seat.role,
      fromStand: move.fromStand,
      stand: move.toStand,
      from: move.departAt,
      to: move.arriveAt
    });
  }
  seat.takeoverAt = move.arriveAt;
  seat.actualStand = move.toStand;
}

function relocate(state, task, command, actor, at, core) {
  const stand = core.text(command.stand, '剩余工作机位');
  const completedWork = core.text(command.completedWork, '原地点已做部分');
  const remainingWork = core.text(command.remainingWork, '新地点待做部分');
  const departure = core.time(command.departAt, '离开原地点时刻');
  const arrival = core.time(at, '实际到达新地点时刻');
  const finish = core.time(command.until, '预计剩余结束');
  const prior = (task.siteMoves || []).at(-1);
  if (prior && Date.parse(prior.arriveAt) === arrival && prior.toStand === stand) {
    core.requireThat(
      Date.parse(prior.departAt) === departure &&
        Date.parse(prior.until) === finish &&
        prior.completedWork === completedWork &&
        prior.remainingWork === remainingWork,
      '相同迁位时刻的记录不一致'
    );
    return null;
  }
  core.requireThat(active.has(task.status), '只有在办或收尾作业可登记实际迁位');
  const from = core.text(task.actualStand, '已核实的原现场');
  core.requireThat(stand !== from, '新机位与原现场相同');
  core.requireThat(
    arrival >= departure && finish > arrival,
    '应按离开、到达、预计余项结束的时序登记'
  );
  core.requireThat(
    departure >= Date.parse(task.lastProgressAt || task.actualStart),
    '迁位早于上一现场事实'
  );
  if (task.pendingSiteChange) {
    core.requireThat(departure >= Date.parse(task.pendingSiteChange.at), '离开时刻早于改位通知');
    if (task.pendingSiteChange.toStand) {
      core.requireThat(stand === task.pendingSiteChange.toStand, '新地点与当前有效机位通知不符');
    }
  }
  const ctx = core.context(state);
  const minutes = ctx.routes.get(JSON.stringify([from, stand]));
  core.requireThat(minutes !== undefined, '迁位方向通行时间待核');
  const earliest = departure + minutes * 60000;
  core.requireThat(
    arrival >= earliest,
    '按有向通行时间，最早可于 ' + new Date(earliest).toISOString() + ' 到达新地点'
  );
  const move = {
    fromStand: from,
    toStand: stand,
    departAt: command.departAt,
    arriveAt: at,
    until: command.until,
    minutes,
    completedWork,
    remainingWork,
    actor: actor.id,
    staffIds: task.assignments.map((seat) => seat.staffId),
    scopeShiftId: task.scopeShiftId || '本班'
  };
  for (const seat of task.assignments) {
    checkRemainingAssignment(state, task, ctx, seat, move, core);
  }
  for (const seat of task.assignments) {
    appendSegments(task, seat, move);
    const person = ctx.staff.get(seat.staffId);
    if (!person.positions) person.positions = [];
    person.positions.push({ at, stand });
  }
  if (!task.siteMoves) task.siteMoves = [];
  task.siteMoves.push(move);
  task.actualStand = stand;
  task.stand = stand;
  task.end = command.until;
  task.lastProgressAt = at;
  delete task.pendingSiteChange;
  delete task.needsEstimate;
  return (
    '在办作业从 ' +
    from +
    ' 转至 ' +
    stand +
    '，原段已做 ' +
    completedWork +
    '，余项 ' +
    remainingWork
  );
}

function validate(task, state, core) {
  if (task.pendingSiteChange != null) {
    const change = task.pendingSiteChange;
    core.requireThat(change && typeof change === 'object', '待核实地点无效');
    core.time(change.at, '改位通知时刻');
    core.text(change.flightId, '改位航段');
    core.text(change.fromStand, '原现场');
    if (change.toStand != null) core.text(change.toStand, '拟接续机位');
  }
  if (task.siteMoves != null) {
    core.requireThat(
      Array.isArray(task.siteMoves) && task.siteMoves.length <= 10000,
      '现场迁位记录无效'
    );
    let lastArrival = -Infinity;
    for (const move of task.siteMoves) {
      const from = core.time(move.departAt, '离开原地点');
      const to = core.time(move.arriveAt, '到达新地点');
      const end = core.time(move.until, '预计剩余结束');
      core.requireThat(to >= from && end > to && from >= lastArrival, '迁位分段时序无效');
      lastArrival = to;
      core.text(move.fromStand, '原现场');
      core.text(move.toStand, '余项现场');
      core.requireThat(move.fromStand !== move.toStand, '迁位起止点须不同');
      core.text(move.completedWork, '原地点已做部分');
      core.text(move.remainingWork, '新地点待做部分');
      core.text(move.actor, '迁位登记人');
      core.requireThat(
        Number.isFinite(move.minutes) && move.minutes >= 0 && to >= from + move.minutes * 60000,
        '归档通行时间或实际到达无效'
      );
      core.requireThat(
        Array.isArray(move.staffIds) &&
          move.staffIds.length > 0 &&
          move.staffIds.every((id) => state.staff.some((person) => person.id === id)),
        '迁位人员记录无效'
      );
    }
  }
  if (task.siteDecisions != null) {
    core.requireThat(
      Array.isArray(task.siteDecisions) && task.siteDecisions.length <= 10000,
      '留在原位的记录无效'
    );
    for (const item of task.siteDecisions) {
      core.time(item.at, '地点核实时刻');
      core.text(item.actor, '核实人');
      core.text(item.reason, '核实依据');
      core.text(item.stand, '核实地点');
    }
  }
}

module.exports = {
  markForReview,
  stay,
  relocate,
  validate
};
