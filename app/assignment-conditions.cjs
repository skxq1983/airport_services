'use strict';

// A missing timestamp needs a business meaning. A timestamp always takes
// precedence over the fallback; removing it restores the declared policy.
const limitDefinitions = [
  { key: 'arrival', field: 'latestArrival', label: '最晚到位' },
  { key: 'completion', field: 'latestEnd', label: '最晚完成' }
];

function validateMissingLimitPolicy(policy) {
  if (policy === undefined) return;
  if (!policy || typeof policy !== 'object' || Array.isArray(policy)) {
    throw new Error('缺失时限的口径须按到位、完成分别登记');
  }
  for (const [key, value] of Object.entries(policy)) {
    if (!limitDefinitions.some((limit) => limit.key === key)) {
      throw new Error('未知的时限项目 ' + key);
    }
    if (value !== 'unknown' && value !== 'notApplicable') {
      throw new Error('空白时限只能标为待核或明确不适用');
    }
  }
}

function effectiveLimits(task) {
  const limits = {};
  for (const { key, field } of limitDefinitions) {
    const value = task[field];
    limits[key] = {
      state: value ? 'specified' : task.missingLimitPolicy?.[key] || 'unknown',
      at: value || null
    };
  }
  return limits;
}

function missingLimitReasons(task, preserveBooking) {
  // Before revision 1.1, separate hard deadlines could not be distinguished
  // from missing ones. A stored seat remains traceable and occupies the
  // calendar. Its missing limits must be resolved before a new commitment.
  if (preserveBooking && task.missingLimitPolicy === undefined) return [];
  const reasons = [];
  const limits = effectiveLimits(task);
  for (const { key, label } of limitDefinitions) {
    if (limits[key].state === 'unknown') reasons.push(label + '时限待核');
  }
  return reasons;
}

function isoOrNull(millis) {
  return Number.isFinite(millis) ? new Date(millis).toISOString() : null;
}

function travelLeg(routes, from, to, departure, deadline, relatedTaskId) {
  const routeMinutes = from && to ? routes.get(JSON.stringify([from, to])) : undefined;
  const earliest =
    typeof routeMinutes === 'number' && Number.isFinite(departure)
      ? departure + routeMinutes * 60_000
      : NaN;
  const slack =
    Number.isFinite(deadline) && Number.isFinite(earliest) ? (deadline - earliest) / 60_000 : null;
  let status = 'unknown';
  if (slack !== null) status = slack >= 0 ? 'onTime' : 'late';
  return {
    from: from || null,
    to: to || null,
    relatedTaskId: relatedTaskId || null,
    departAt: isoOrNull(departure),
    deadlineAt: isoOrNull(deadline),
    routeMinutes: routeMinutes ?? null,
    earliestArrivalAt: isoOrNull(earliest),
    slackMinutes: slack,
    status
  };
}

function appendTravelReason(leg, direction, reasons) {
  let label = direction;
  if (leg.relatedTaskId) label += ' ' + leg.relatedTaskId + ' ';
  if (!leg.from || !leg.to) {
    reasons.push(label + '地点待核');
  } else if (leg.routeMinutes === null) {
    reasons.push(label + '通行用时待核');
  } else if (leg.status === 'unknown') {
    reasons.push(label + '时限或出发时刻待核');
  } else if (leg.status === 'late') {
    reasons.push(
      label + '最早到位 ' + leg.earliestArrivalAt + '，不足' + Math.ceil(-leg.slackMinutes) + '分钟'
    );
  }
}

// For a normal booking, arrival is constrained both by the planned start
// and by any earlier briefing/positioning time. For actual work, the
// original target is historical; the accepted start of this segment wins.
function arrivalDeadline(task, start, mode = {}) {
  if (mode.actual || task.status !== 'planned') return start;
  const { arrival } = effectiveLimits(task);
  if (arrival.state === 'specified') {
    return Math.min(start, Date.parse(arrival.at));
  }
  if (arrival.state === 'notApplicable' || mode.preserveBooking) return start;
  return NaN;
}

function delayedPredecessor(label, ready, start, end, latestEnd) {
  const delay = ready - start;
  let detail = label + '，预计晚' + Math.ceil(delay / 60_000) + '分钟';
  if (latestEnd) {
    const shortfall = end + delay - Date.parse(latestEnd);
    if (shortfall > 0)
      detail += '，按所需时长至最晚完成不足' + Math.ceil(shortfall / 60_000) + '分钟';
  }
  return detail;
}

function checkSeatReduction(task, nextNeeds) {
  const demand = new Map();
  for (const seat of task.assignments) {
    demand.set(seat.role, (demand.get(seat.role) || 0) + 1);
  }
  for (const [role, occupied] of demand) {
    const wanted = Object.hasOwn(nextNeeds, role) ? nextNeeds[role] : 0;
    if (wanted < occupied) {
      throw new Error(
        '岗位' + role + '仍有' + occupied + '人已确认，先明确撤回或换派人员，再将需求调低'
      );
    }
  }
}

function describeSeatChanges(previous, nextNeeds) {
  const changes = [];
  const roles = new Set([...Object.keys(previous), ...Object.keys(nextNeeds)]);
  for (const role of roles) {
    const prior = previous[role] || 0;
    const next = nextNeeds[role] || 0;
    if (prior !== next) changes.push(role + ' ' + prior + '→' + next);
  }
  return changes.join('、');
}

module.exports = {
  delayedPredecessor,
  appendTravelReason,
  arrivalDeadline,
  checkSeatReduction,
  describeSeatChanges,
  effectiveLimits,
  missingLimitReasons,
  travelLeg,
  validateMissingLimitPolicy
};
