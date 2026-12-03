'use strict';

const stamp = (input) => (input == null ? undefined : Date.parse(input));

function followupFor(task, role) {
  return (task.gapReviews || []).find((entry) => entry.role === role);
}

function latestAssignment(task, role) {
  let answer = null;
  for (const seat of task.assignments) {
    if (seat.role !== role || !seat.assignedAt) continue;
    if (!answer || stamp(seat.assignedAt) > stamp(answer)) answer = seat.assignedAt;
  }
  return answer;
}

function projectRole(task, role, missing, at) {
  const review = followupFor(task, role);
  const owner = review?.owner || task.owner || null;
  const nextContactAt = review?.nextContactAt || null;
  const status =
    missing === 0
      ? 'filled'
      : !owner || !nextContactAt
        ? 'unassigned'
        : stamp(nextContactAt) <= stamp(at)
          ? 'due'
          : 'scheduled';
  const recentConflict = (task.exceptions || [])
    .slice()
    .reverse()
    .find((item) => item.role === role);
  return {
    role,
    required: task.needs[role],
    assigned: task.assignments.filter((seat) => seat.role === role).length,
    missing,
    owner,
    nextContactAt: missing ? nextContactAt : null,
    note: review?.note || '',
    status,
    reason:
      review?.note ||
      recentConflict?.reasons?.join('、') ||
      (missing ? '尚未落实全部岗位名额' : '已无待补名额'),
    lastReviewAt: review?.lastReviewAt || null,
    lastReviewedBy: review?.lastReviewedBy || null,
    lastConfirmedAt:
      review?.lastConfirmedAt || (missing === 0 ? latestAssignment(task, role) : null),
    contacts: structuredClone(review?.contacts || [])
  };
}

function project(task, counts, at) {
  const rows = [];
  for (const [role, missing] of Object.entries(counts)) {
    rows.push(projectRole(task, role, missing, at));
  }
  return rows;
}

function assureRecord(task, role) {
  if (!task.gapReviews) task.gapReviews = [];
  let entry = followupFor(task, role);
  if (!entry) {
    entry = { role, contacts: [] };
    task.gapReviews.push(entry);
  }
  return entry;
}

function review(task, command, actor, at, core) {
  const role = core.text(command.role, '跟办岗位');
  const owner = core.text(command.owner, '缺口跟办人');
  const note = core.text(command.note, '本次核实结果或缺口原因');
  const next = core.time(command.nextContactAt, '下次联系时点');
  core.requireThat(
    Object.hasOwn(task.needs, role) && core.gaps(task)[role] > 0,
    '该岗位当前没有未补名额'
  );
  core.requireThat(next > stamp(at), '下次联系应晚于本次核实时点');
  const target = assureRecord(task, role);
  if (target.lastReviewAt) {
    core.requireThat(stamp(at) >= stamp(target.lastReviewAt), '回查早于上次核实');
    if (
      stamp(at) === stamp(target.lastReviewAt) &&
      target.lastReviewedBy === actor.id &&
      target.owner === owner &&
      stamp(target.nextContactAt) === next &&
      target.note === note
    )
      return null;
  }
  if (!target.contacts) target.contacts = [];
  target.contacts.push({
    at,
    actor: actor.id,
    owner,
    nextContactAt: command.nextContactAt,
    note,
    missing: core.gaps(task)[role]
  });
  target.note = note;
  target.owner = owner;
  target.lastReviewAt = at;
  target.lastReviewedBy = actor.id;
  target.nextContactAt = command.nextContactAt;
  return (
    role + '缺口仍有' + core.gaps(task)[role] + '人，' + owner + '下次联系 ' + command.nextContactAt
  );
}

function afterChanges(before, state, at, core) {
  const previousTasks = new Map(before.tasks.map((task) => [task.id, task]));
  for (const task of state.tasks) {
    if (task.status !== 'planned') continue;
    const previous = previousTasks.get(task.id);
    if (!previous) continue;
    const oldGaps = core.gaps(previous);
    const newGaps = core.gaps(task);
    for (const [role, count] of Object.entries(newGaps)) {
      const beforeCount = oldGaps[role];
      if (beforeCount === count) continue;
      if (count === 0 && beforeCount > 0) {
        const row = assureRecord(task, role);
        row.lastConfirmedAt = at;
        row.nextContactAt = null;
      }
      if (count > 0 && beforeCount === 0) {
        const row = assureRecord(task, role);
        row.lastOpenedAt = at;
        row.owner = task.owner;
        row.nextContactAt = at;
        row.note = '原有效名额重新出现缺口，待调度复核';
      }
    }
  }
}

function acceptCoordinator(task, offer, at, core) {
  for (const [role, missing] of Object.entries(core.gaps(task))) {
    if (!missing) continue;
    const row = assureRecord(task, role);
    row.owner = offer.to;
    row.nextContactAt = offer.nextCheckAt || row.nextContactAt || at;
    row.note = row.note || '缺额已由接班方承接跟办';
  }
}

function validate(task, core) {
  if (task.gapReviews == null) return;
  core.requireThat(
    Array.isArray(task.gapReviews) && task.gapReviews.length <= 10000,
    '岗位跟办记录格式无效'
  );
  const seen = new Set();
  for (const entry of task.gapReviews) {
    core.requireThat(entry && typeof entry === 'object', '缺额跟办项目无效');
    core.text(entry.role, '跟办岗位');
    core.requireThat(!seen.has(entry.role), '岗位跟办记录重复');
    seen.add(entry.role);
    if (entry.owner != null) core.text(entry.owner, '跟办责任人');
    if (entry.note != null) core.text(entry.note, '跟办记录');
    for (const key of ['lastConfirmedAt', 'lastOpenedAt', 'lastReviewAt', 'nextContactAt']) {
      if (entry[key] != null) core.time(entry[key], key);
    }
    if (entry.lastReviewedBy != null) core.text(entry.lastReviewedBy, '缺口核实人');
    core.requireThat(
      Array.isArray(entry.contacts) && entry.contacts.length <= 10000,
      '回查历史无效'
    );
    for (const contact of entry.contacts) {
      core.text(contact.actor, '核实人');
      core.text(contact.note, '核实结果');
      core.text(contact.owner, '跟办人');
      core.requireThat(
        Number.isInteger(contact.missing) && contact.missing > 0,
        '核实时的缺额无效'
      );
      core.requireThat(
        core.time(contact.nextContactAt, '下次核实') > core.time(contact.at, '核实时点'),
        '回查记录时间无效'
      );
    }
  }
}

module.exports = {
  review,
  project,
  afterChanges,
  acceptCoordinator,
  validate
};
