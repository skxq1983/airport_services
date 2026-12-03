'use strict';

const gaps = require('./gap-followup.cjs');
const handoverDesk = require('./handover-coordination.cjs');
const legacyShift = '本班';

function scopeOf(task) {
  return task.scopeShiftId || legacyShift;
}

function scopesOf(state) {
  const names = new Set();
  for (const task of state.tasks) {
    names.add(scopeOf(task));
    for (const block of task.shiftArchive || []) names.add(block.scopeShiftId);
  }
  if (!names.size) names.add(legacyShift);
  return [...names].sort();
}

function registeredScope(task, command, at, actor, core) {
  const scope = core.text(command.scopeShiftId, '负责班次');
  const reason = core.text(command.reason, '班次归属依据');
  if (task.scopeShiftId === scope) return null;
  // Legacy tasks may have been prepared or even started before shift
  // attribution was available. A one-time explicit identification adopts
  // the same facts; subsequent live transfers go through an accepted handover.
  if (task.scopeShiftId) {
    core.requireThat(
      task.status === 'planned' && !task.assignments.length,
      '已实际承担的分工须经交接办理跨班转移'
    );
    core.requireThat(
      !(task.shiftArchive || []).length && !(task.scopePeople || []).length,
      '有正式分工历史的作业须保留原班归属'
    );
  }
  const oldScope = scopeOf(task);
  task.scopeShiftId = scope;
  if (oldScope === legacyShift && !(task.shiftArchive || []).length) {
    for (const item of task.scopePeople || []) {
      if (item.scopeShiftId === oldScope) item.scopeShiftId = scope;
    }
    for (const item of task.worked || []) {
      if (!item.scopeShiftId || item.scopeShiftId === oldScope) item.scopeShiftId = scope;
    }
  }
  task.scopeRegisteredBy = actor.id;
  task.scopeRegisteredAt = at;
  return '作业 ' + task.id + ' 归属 ' + scope + '，依据 ' + reason;
}

function combinePerson(map, staffId, actual) {
  if (!staffId) return;
  map.set(staffId, Boolean(map.get(staffId) || actual));
}

function participants(task, state) {
  const scope = scopeOf(task);
  const persons = new Map();
  for (const row of task.scopePeople || []) {
    if (row.scopeShiftId === scope) combinePerson(persons, row.staffId, row.actual);
  }
  for (const member of task.assignments) {
    combinePerson(persons, member.staffId, Boolean(member.arrivedAt || task.actualStart));
  }
  for (const row of task.worked || []) {
    if ((row.scopeShiftId || scope) === scope) combinePerson(persons, row.staffId, true);
  }
  if (!task.shiftArchive?.length) {
    // Old persisted shifts have no scopePeople field. Use the existing
    // accepted-command history for workers who were later replaced.
    for (const event of state.history) {
      if (event.taskId !== task.id || !event.staffId) continue;
      if (event.type === 'assign') combinePerson(persons, event.staffId, false);
    }
    for (const event of task.feedback || []) {
      if (event.action === 'arrive') combinePerson(persons, event.staffId, true);
    }
  }
  const participantIds = [...persons.keys()].sort();
  const actualParticipantIds = participantIds.filter((staffId) => persons.get(staffId));
  return {
    participantIds,
    actualParticipantIds,
    participantCount: participantIds.length,
    actualParticipantCount: actualParticipantIds.length
  };
}

function beforeTransfer(task, state, at, actor, nextScope, core) {
  core.text(nextScope, '接收班次');
  if (nextScope === scopeOf(task)) return null;
  return {
    scopeShiftId: scopeOf(task),
    toShiftId: nextScope,
    endedAt: at,
    actor: actor.id,
    row: rowFor(task, state, at, core)
  };
}

function completeTransfer(task, archived, nextScope, at) {
  if (!archived) return;
  if (!task.shiftArchive) task.shiftArchive = [];
  // The transfer closes the outgoing shift at the actual acknowledgement.
  // Continuing team members also acquire a new segment at that boundary,
  // otherwise a later final release would count their whole shift twice.
  if (['running', 'paused', 'closing'].includes(task.status)) {
    if (!task.worked) task.worked = [];
    for (const seat of task.assignments) {
      const from = seat.takeoverAt || task.actualStart;
      if (Date.parse(from) < Date.parse(at)) {
        task.worked.push({
          scopeShiftId: archived.scopeShiftId,
          staffId: seat.staffId,
          role: seat.role,
          stand: task.actualStand,
          from,
          to: at
        });
        seat.takeoverAt = at;
      }
    }
    archived.row.worked = structuredClone(
      task.worked.filter(
        (block) => (block.scopeShiftId || archived.scopeShiftId) === archived.scopeShiftId
      )
    );
  }
  archived.row.nextAction = '已由' + nextScope + '接续，核对接班回执';
  archived.row.nextDueAt = at;
  archived.row.nextOwner = archived.row.owner;
  archived.row.transferredTo = nextScope;
  task.shiftArchive.push(archived);
  task.scopeShiftId = nextScope;
}

function pendingAction(task, counts, at, issue) {
  if (task.status === 'done' || task.status === 'cancelled') {
    return { nextOwner: null, nextAction: null, nextDueAt: null };
  }
  if (issue) {
    return {
      nextOwner: issue.temporaryOwner || '值班负责人',
      nextAction: issue.temporaryOwner
        ? '跟进现场接手并核查原人员实际释放'
        : '为未接手的现场工作指定在岗临时协调人',
      nextDueAt: issue.nextCheckAt || issue.availableTo
    };
  }
  for (const kind of ['execution', 'gap']) {
    const offer = task.handover?.[kind];
    if (offer && !offer.acceptedAt) {
      return {
        nextOwner: offer.from,
        nextAction: '核实 ' + offer.to + (kind === 'gap' ? ' 的缺额接手' : ' 的现场接手'),
        nextDueAt: offer.nextCheckAt || offer.at
      };
    }
  }
  const executionOwner = task.assignments.map((seat) => seat.staffId).join('、') || task.owner;
  if (task.status === 'closing') {
    return {
      nextOwner: executionOwner,
      nextAction: '确认收尾完毕和实际人员释放',
      nextDueAt: task.handover?.execution?.nextCheckAt || task.end || task.cancelledAt
    };
  }
  if (task.status === 'paused') {
    return {
      nextOwner: executionOwner,
      nextAction: '核实现场条件并反馈恢复或收尾',
      nextDueAt: task.handover?.execution?.nextCheckAt || task.end || at
    };
  }
  if (task.status === 'running') {
    return {
      nextOwner: executionOwner,
      nextAction: task.handover?.execution?.remainingWork || '反馈剩余工作进度或实际完工',
      nextDueAt: task.handover?.execution?.nextCheckAt || task.end || at
    };
  }
  const followups = gaps
    .project(task, counts, at)
    .filter((row) => row.missing)
    .sort((a, b) => {
      const first = Date.parse(a.nextContactAt || at);
      const second = Date.parse(b.nextContactAt || at);
      return first - second || a.role.localeCompare(b.role);
    });
  if (followups.length) {
    const first = followups[0];
    return {
      nextOwner: first.owner || task.owner,
      nextAction: (first.owner || '值班负责人') + '复核' + first.role + '缺额',
      nextDueAt: first.nextContactAt || at
    };
  }
  return {
    nextOwner: task.owner,
    nextAction: '核实现场到位及开工条件',
    nextDueAt: task.latestArrival || task.start || at
  };
}

function rowFor(task, state, at, core) {
  const counts = core.gaps(task);
  return {
    id: task.id,
    flightId: task.flightId,
    name: task.name,
    scopeShiftId: scopeOf(task),
    status: task.status,
    owner: task.owner,
    stand: task.actualStand || task.stand,
    latestArrival: task.latestArrival || task.start,
    needs: structuredClone(task.needs),
    actualStart: task.actualStart || null,
    actualEnd: task.actualEnd || null,
    gaps: counts,
    gapFollowups: gaps.project(task, counts, at),
    staffIds: task.assignments.map((seat) => seat.staffId),
    assignments: structuredClone(task.assignments),
    worked: structuredClone(
      (task.worked || []).filter((block) => (block.scopeShiftId || scopeOf(task)) === scopeOf(task))
    ),
    handover: structuredClone(task.handover || {}),
    siteMoves: structuredClone(
      (task.siteMoves || []).filter(
        (move) => (move.scopeShiftId || scopeOf(task)) === scopeOf(task)
      )
    ),
    ...participants(task, state),
    ...pendingAction(task, counts, at, handoverDesk.project(task, state.staff, at))
  };
}

function mergeParticipantRows(original, newer) {
  const merged = structuredClone(newer);
  for (const key of ['participantIds', 'actualParticipantIds']) {
    merged[key] = [...new Set([...original[key], ...newer[key]])].sort();
  }
  merged.participantCount = merged.participantIds.length;
  merged.actualParticipantCount = merged.actualParticipantIds.length;
  return merged;
}

function rowsForScope(state, scope, at, core) {
  const result = [];
  for (const task of state.tasks) {
    let row = null;
    for (const archived of task.shiftArchive || []) {
      if (archived.scopeShiftId !== scope || Date.parse(archived.endedAt) > Date.parse(at))
        continue;
      row = row ? mergeParticipantRows(row, archived.row) : structuredClone(archived.row);
    }
    if (scopeOf(task) === scope) {
      const current = rowFor(task, state, at, core);
      row = row ? mergeParticipantRows(row, current) : current;
    }
    if (row) result.push(row);
  }
  return result;
}

function summarizeRows(rows) {
  const complete = rows.filter((row) => row.status === 'done').length;
  const cancelled = rows.filter((row) => row.status === 'cancelled').length;
  return {
    total: rows.length,
    done: complete,
    cancelled,
    open: rows.length - complete - cancelled,
    gaps: rows.reduce((sum, row) => sum + Object.values(row.gaps).reduce((a, b) => a + b, 0), 0),
    participantCount: rows.reduce((sum, row) => sum + row.participantCount, 0),
    actualParticipantCount: rows.reduce((sum, row) => sum + row.actualParticipantCount, 0)
  };
}

function close(state, command, actor, at, core) {
  const id = core.text(command.shiftId, '结算记录编号');
  const available = scopesOf(state);
  if (available.length > 1) core.text(command.scopeShiftId, '混合班次必须明确核对的班次');
  const scope = core.text(command.scopeShiftId || available[0], '核对班次');
  core.requireThat(available.includes(scope), '所选班次没有该工作区的作业');
  const existing = (state.reports || []).find((report) => report.id === id);
  if (existing) {
    core.requireThat(
      Date.parse(existing.asOf) === Date.parse(at) &&
        (existing.scopeShiftId || legacyShift) === scope,
      '该班次已结算，复核请用新的结算标识'
    );
    return null;
  }
  core.requireThat(
    !state.history.some((event) => Date.parse(event.at) > Date.parse(at)),
    '截止之前的历史结算请查询已保存快照'
  );
  const rows = rowsForScope(state, scope, at, core);
  const summary = summarizeRows(rows);
  if (!state.reports) state.reports = [];
  state.reports.push({
    id,
    scopeShiftId: scope,
    asOf: at,
    recordedAt: new Date().toISOString(),
    actor: actor.id,
    summary,
    rows
  });
  return (
    '班次 ' +
    scope +
    ' 结算 ' +
    id +
    '，共' +
    rows.length +
    '项，正式参与' +
    summary.participantCount +
    '人次，现场参与' +
    summary.actualParticipantCount +
    '人次'
  );
}

function rememberPerson(task, scope, seat, actual, at) {
  if (!task.scopePeople) task.scopePeople = [];
  let saved = task.scopePeople.find(
    (row) => row.scopeShiftId === scope && row.staffId === seat.staffId
  );
  if (!saved) {
    saved = {
      scopeShiftId: scope,
      staffId: seat.staffId,
      role: seat.role,
      firstConfirmedAt: seat.assignedAt || at,
      actual: Boolean(actual)
    };
    task.scopePeople.push(saved);
  } else if (actual) {
    saved.actual = true;
  }
}

function recordAttendance(beforeState, state, command, at) {
  const id = command.taskId;
  if (!id) return;
  const task = state.tasks.find((item) => item.id === id);
  const before = beforeState.tasks.find((item) => item.id === id);
  if (!task || !before) return;
  if (
    !['assign', 'unassign', 'progress', 'acceptHandover', 'relocateTask', 'cancel'].includes(
      command.type
    )
  )
    return;
  for (const seat of before.assignments) {
    rememberPerson(task, scopeOf(before), seat, before.actualStart || seat.arrivedAt, at);
  }
  for (const seat of task.assignments) {
    rememberPerson(task, scopeOf(task), seat, task.actualStart || seat.arrivedAt, at);
  }
}

function validateScope(task, state, core) {
  if (task.scopeShiftId != null) core.text(task.scopeShiftId, '负责班次');
  if (task.scopePeople != null) {
    core.requireThat(
      Array.isArray(task.scopePeople) && task.scopePeople.length <= 10000,
      '参与人次登记无效'
    );
    const seen = new Set();
    for (const item of task.scopePeople) {
      core.text(item.scopeShiftId, '人员承担班次');
      core.requireThat(
        state.staff.some((person) => person.id === item.staffId),
        '参与登记人员不存在'
      );
      core.text(item.role, '参与岗位');
      core.time(item.firstConfirmedAt, '首次分工时刻');
      core.requireThat(typeof item.actual === 'boolean', '现场参与标记无效');
      const key = JSON.stringify([item.scopeShiftId, item.staffId]);
      core.requireThat(!seen.has(key), '同班同项参与人员重复');
      seen.add(key);
    }
  }
  if (task.shiftArchive == null) return;
  core.requireThat(
    Array.isArray(task.shiftArchive) && task.shiftArchive.length <= 10000,
    '交出班次记录无效'
  );
  let last = -Infinity;
  for (const archived of task.shiftArchive) {
    core.text(archived.scopeShiftId, '交出班');
    core.text(archived.toShiftId, '接收班');
    core.text(archived.actor, '交接经办人');
    const finish = core.time(archived.endedAt, '班次接续时间');
    core.requireThat(finish >= last, '班次历史时间倒序');
    last = finish;
    const row = archived.row;
    core.requireThat(
      row && row.id === task.id && row.scopeShiftId === archived.scopeShiftId,
      '班次历史引用了其他作业或班次'
    );
    core.requireThat(
      Array.isArray(row.participantIds) &&
        Array.isArray(row.actualParticipantIds) &&
        row.participantCount === new Set(row.participantIds).size &&
        row.actualParticipantCount === new Set(row.actualParticipantIds).size,
      '交班人次明细无效'
    );
    core.requireThat(
      row.actualParticipantIds.every((id) => row.participantIds.includes(id)),
      '现场人次超出确认人员'
    );
    core.requireThat(
      row.gaps &&
        typeof row.gaps === 'object' &&
        Object.values(row.gaps).every((n) => Number.isInteger(n) && n >= 0),
      '交班缺额无效'
    );
  }
}

module.exports = {
  scopeOf,
  scopesOf,
  registeredScope,
  beforeTransfer,
  completeTransfer,
  close,
  rowFor,
  recordAttendance,
  validateScope
};
