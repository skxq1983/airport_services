'use strict';

const fields = new Set([
  'skills',
  'skillStatus',
  'availableFrom',
  'availableTo',
  'availabilityStatus',
  'present'
]);

function checkStatus(person) {
  for (const key of ['availabilityStatus', 'skillStatus']) {
    if (person[key] !== undefined && !['confirmed', 'unknown'].includes(person[key])) {
      throw new Error('人员的资格与可用时段须分别标为已核实或待核');
    }
  }
}

function revisePerson(state, cmd, at, core) {
  const person = core.lookup(state.staff, cmd.staffId, '人员');
  core.text(cmd.reason, '人员条件修订原因');
  const changes = cmd.changes;
  core.requireThat(
    changes && typeof changes === 'object' && !Array.isArray(changes),
    '请分别提交本次核实的人员条件'
  );
  const keys = Object.keys(changes);
  core.requireThat(keys.length > 0 && keys.every((key) => fields.has(key)), '不支持的人员修改项');
  if (person.conditionsRevisedAt) {
    core.requireThat(
      Date.parse(at) >= Date.parse(person.conditionsRevisedAt),
      '人员条件已有较新确认，先复核最新记录'
    );
  }
  const before = {};
  const after = {};
  for (const key of keys) {
    const value = changes[key];
    core.requireThat(value !== null && value !== undefined, '人员条件不能留空，请明确核实状态');
    if (JSON.stringify(person[key]) === JSON.stringify(value)) continue;
    before[key] = structuredClone(person[key] ?? null);
    after[key] = structuredClone(value);
    person[key] = structuredClone(value);
  }
  if (!Object.keys(after).length) return null;
  checkStatus(person);
  person.conditionsRevisedAt = at;
  return {
    detail: '核实人员 ' + person.id + ' 的资格或可用条件，原因 ' + cmd.reason,
    evidence: { before, after, reason: cmd.reason }
  };
}

function cancelLeg(state, cmd, actor, at, core, cancelTask) {
  const flight = core.lookup(state.flights, cmd.flightId, '航段');
  core.text(cmd.reason, '整段撤销原因');
  const last = flight.cancellation;
  if (last && Date.parse(at) === Date.parse(last.at) && last.reason === cmd.reason) return null;
  core.requireThat(!last || Date.parse(at) > Date.parse(last.at), '撤销通知的有效顺序待核');
  const changed = [];
  const shared = [];
  const finished = [];
  const previous = new Map();
  for (const leg of state.flights) {
    const decision = leg.cancellation;
    if (decision) {
      previous.set(
        leg.id,
        new Set([...decision.shared, ...decision.changed, ...decision.preserved])
      );
    }
  }
  for (const task of state.tasks) {
    const served = [task.flightId, ...(task.linkedFlightIds || [])];
    if (!served.includes(flight.id)) continue;
    if (['done', 'cancelled', 'closing'].includes(task.status)) {
      finished.push(task.id);
      continue;
    }
    // A withdrawal concerns the jobs recorded when it was accepted. A
    // separately confirmed later occurrence may also serve the same two
    // legs, without inheriting the earlier occurrence's withdrawal.
    if (served.some((id) => id !== flight.id && !previous.get(id)?.has(task.id))) {
      shared.push(task.id);
      continue;
    }
    if (cancelTask(state, task, cmd, at) !== null) changed.push(task.id);
  }
  flight.cancellation = {
    at,
    by: actor.id,
    reason: cmd.reason,
    changed,
    shared,
    preserved: finished
  };
  return {
    changed,
    detail:
      '撤销航段 ' +
      flight.id +
      ' 后续保障，处置 ' +
      changed.length +
      ' 项，保留共用 ' +
      shared.length +
      ' 项，保留既有去向 ' +
      finished.length +
      ' 项，原因 ' +
      cmd.reason,
    evidence: { ...flight.cancellation }
  };
}

module.exports = { checkStatus, revisePerson, cancelLeg };
