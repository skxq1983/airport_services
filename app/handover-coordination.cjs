'use strict';

const live = new Set(['running', 'paused', 'closing']);

function coversContact(person, start, end) {
  if (!person || person.present !== true || person.availabilityStatus === 'unknown') return false;
  const dutyStart = Date.parse(person.availableFrom);
  const dutyEnd = Date.parse(person.availableTo);
  if (!(dutyStart <= start && start < dutyEnd && end <= dutyEnd)) return false;
  return !person.absences.some((absence) => {
    const begin = Date.parse(absence.from);
    const finish = absence.returnPending || !absence.to ? Infinity : Date.parse(absence.to);
    return (begin <= start && start < finish) || (start < end && begin < end && start < finish);
  });
}

function recordFor(task, offer, at) {
  const episode = offer.coordinationSince || offer.at;
  return (task.handoverCoordination || []).findLast(
    (entry) =>
      entry.fromStaffId === offer.from &&
      Date.parse(entry.episodeAt) === Date.parse(episode) &&
      Date.parse(entry.at) <= Date.parse(at)
  );
}

function project(task, people, at) {
  const offer = task.handover?.execution;
  if (!live.has(task.status) || !offer || offer.acceptedAt) return null;
  const review = Date.parse(at);
  const getStaff = (id) =>
    people instanceof Map ? people.get(id) : people.find((person) => person.id === id);
  const previous = getStaff(offer.from);
  const until = Date.parse(previous?.availableTo);
  if (!Number.isFinite(until) || !(review >= until && review >= Date.parse(offer.at))) return null;

  const item = recordFor(task, offer, at);
  const stillOnDuty = item && coversContact(getStaff(item.owner), review, review);
  return {
    status: stillOnDuty ? 'coordinated' : 'needsCoordinator',
    fromStaffId: offer.from,
    toStaffId: offer.to,
    availableTo: previous.availableTo,
    temporaryOwner: stillOnDuty ? item.owner : null,
    reason: item?.reason || null,
    nextCheckAt: stillOnDuty ? item.nextCheckAt : null,
    reviewDue: Boolean(stillOnDuty && review >= Date.parse(item.nextCheckAt))
  };
}

function warnings(item) {
  if (item.status === 'needsCoordinator') {
    return '交接待协调：原执行人可用时段已结束，请值班负责人指定在岗临时协调人';
  }
  return (
    '交接待协调：临时协调人 ' +
    item.temporaryOwner +
    (item.reviewDue ? ' 的回查时刻已到' : '，下次回查 ' + item.nextCheckAt)
  );
}

function arrange(state, task, command, actor, at, core) {
  core.permission(actor.role === 'supervisor');
  const offer = task.handover?.execution;
  const people = new Map(state.staff.map((person) => [person.id, person]));
  const issue = project(task, people, at);
  core.requireThat(issue, '仅可为已到可用时段末端、仍未接手的执行交接指定临时协调人');
  const owner = core.text(command.owner, '在岗临时协调人');
  const reason = core.text(command.reason, '临时协调依据');
  const start = core.time(at, '指定临时协调时刻');
  const end = core.time(command.nextCheckAt, '临时协调下次核查');
  core.requireThat(end > start, '临时协调下次核查须晚于本次指定时刻');
  core.requireThat(
    coversContact(people.get(owner), start, end),
    '临时协调人须已到岗并可在岗至下次核查'
  );
  const prev = (task.handoverCoordination || []).at(-1);
  if (prev) {
    core.requireThat(start >= Date.parse(prev.at), '临时协调登记早于已有记录');
    if (
      Date.parse(prev.at) === start &&
      prev.owner === owner &&
      prev.reason === reason &&
      Date.parse(prev.nextCheckAt) === end &&
      prev.by === actor.id
    )
      return null;
  }
  if (!task.handoverCoordination) task.handoverCoordination = [];
  task.handoverCoordination.push({
    episodeAt: offer.coordinationSince || offer.at,
    fromStaffId: offer.from,
    toStaffId: offer.to,
    owner,
    reason,
    at,
    nextCheckAt: command.nextCheckAt,
    by: actor.id
  });
  return (
    '交接待协调，指定在岗临时协调人 ' +
    owner +
    '，下次回查 ' +
    command.nextCheckAt +
    '，依据 ' +
    reason
  );
}

function validate(task, state, core) {
  const list = task.handoverCoordination;
  if (list == null) return;
  core.requireThat(Array.isArray(list) && list.length <= 10000, '临时协调登记无效');
  const people = new Set(state.staff.map((person) => person.id));
  let last = -Infinity;
  for (const item of list) {
    const at = core.time(item.at, '临时协调登记时刻');
    core.requireThat(
      at >= last && core.time(item.episodeAt, '交接提出时刻') <= at,
      '临时协调登记顺序无效'
    );
    core.requireThat(
      people.has(item.owner) && people.has(item.fromStaffId) && people.has(item.toStaffId),
      '临时协调登记引用的人员不存在'
    );
    core.requireThat(core.time(item.nextCheckAt, '下次回查') > at, '临时协调回查时刻无效');
    core.text(item.reason, '临时协调依据');
    core.text(item.by, '临时协调经办人');
    last = at;
  }
}

module.exports = { project, arrange, validate, warnings };
