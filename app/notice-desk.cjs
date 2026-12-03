'use strict';

/**
 * External reports have a durable receipt of their own. A flight number may be
 * reused on the next traffic day: saving the receipt must never pick the first
 * matching flight or manufacture a second task.
 */
const receiptStates = new Set(['pending', 'claimed', 'resolved']);
const directions = new Set(['arrival', 'departure']);

function receiptIdentity(command) {
  return {
    number: command.number,
    date: command.date ?? null,
    direction: command.direction ?? null,
    leg: command.leg ?? null,
    stand: command.stand ?? null,
    scheduledAt: command.scheduledAt ?? null,
    note: command.note
  };
}

function sameReceipt(first, second) {
  const a = receiptIdentity(first);
  const b = receiptIdentity(second);
  if (a.scheduledAt && b.scheduledAt) {
    a.scheduledAt = Date.parse(a.scheduledAt);
    b.scheduledAt = Date.parse(b.scheduledAt);
  }
  return Object.keys(a).every((key) => a[key] === b[key]);
}

function matchingFlights(flights, receipt) {
  return flights.filter((flight) => {
    if (flight.number !== receipt.number) return false;
    if (receipt.date && flight.date !== receipt.date) return false;
    if (receipt.direction && flight.direction !== receipt.direction) return false;
    return !receipt.leg || flight.leg === receipt.leg;
  });
}

function requiredClarification(matches) {
  if (!matches.length) return ['核实航班号、运行日和航段是否已登记'];
  if (matches.length === 1) return ['核对通知与具体航段后确认'];
  const differences = [];
  if (new Set(matches.map((flight) => flight.date)).size > 1) differences.push('运行日期');
  if (new Set(matches.map((flight) => flight.direction)).size > 1) differences.push('进出港方向');
  if (new Set(matches.map((flight) => flight.leg || '')).size > 1) differences.push('航段次序');
  return differences.length ? differences : ['具体航段标识'];
}

function projectNotices(state) {
  return (state.notices || []).map((receipt) => {
    const matches = matchingFlights(state.flights, receipt);
    return {
      ...structuredClone(receipt),
      candidateFlightIds: matches.map((flight) => flight.id),
      needsClarification: receipt.status === 'resolved' ? [] : requiredClarification(matches)
    };
  });
}

function validateInput(receipt, core) {
  core.text(receipt.id, '通知流水号');
  core.text(receipt.number, '通知航班号');
  core.text(receipt.note, '原通知或待核内容');
  if (receipt.date != null) core.date(receipt.date, '通知运行日');
  if (receipt.direction != null)
    core.requireThat(directions.has(receipt.direction), '通知航段方向无效');
  if (receipt.leg != null) core.text(receipt.leg, '通知航段次序');
  if (receipt.stand != null) core.text(receipt.stand, '通知机位');
  if (receipt.scheduledAt != null) core.time(receipt.scheduledAt, '通知计划时刻');
}

function validateNotices(state, core) {
  if (state.notices == null) return;
  core.requireThat(
    Array.isArray(state.notices) && state.notices.length <= 10000,
    '航班通知队列无效'
  );
  const seen = new Set();
  for (const receipt of state.notices) {
    core.requireThat(receipt && typeof receipt === 'object', '航班通知记录无效');
    validateInput(receipt, core);
    core.requireThat(!seen.has(receipt.id), '通知流水号重复');
    seen.add(receipt.id);
    core.requireThat(receiptStates.has(receipt.status), '通知状态无效');
    core.time(receipt.receivedAt, '通知接收时刻');
    core.text(receipt.recordedBy, '通知登记人');
    if (receipt.owner != null) core.text(receipt.owner, '通知责任人');
    if (receipt.status === 'claimed' || receipt.status === 'resolved') {
      core.text(receipt.owner, '认领人');
      core.time(receipt.claimedAt, '通知认领时刻');
      core.requireThat(
        Date.parse(receipt.claimedAt) >= Date.parse(receipt.receivedAt),
        '认领早于通知接收'
      );
    }
    if (receipt.status === 'resolved') {
      core.requireThat(
        state.flights.some((flight) => flight.id === receipt.flightId),
        '已销项通知所指航段不存在'
      );
      core.text(receipt.resolution, '通知核实依据');
      core.requireThat(
        ['superseded', 'apply'].includes(receipt.disposition || 'apply'),
        '销项处理方式无效'
      );
      core.text(receipt.resolvedBy, '通知销项人');
      core.time(receipt.resolvedAt, '通知销项时刻');
      core.requireThat(
        Date.parse(receipt.resolvedAt) >= Date.parse(receipt.claimedAt),
        '销项早于通知认领'
      );
    }
  }
}

function registerNotice(state, command, actor, at, core) {
  const id = core.text(command.noticeId, '通知流水号');
  const notice = {
    id,
    ...receiptIdentity(command),
    status: 'pending',
    owner: command.owner || null,
    receivedAt: at,
    recordedBy: actor.id
  };
  validateInput(notice, core);
  if (notice.owner) core.text(notice.owner, '拟跟办人');
  const existing = (state.notices || []).find((item) => item.id === id);
  if (existing) {
    core.requireThat(sameReceipt(existing, notice), '同一通知流水号内容不同，请核实编号');
    return null;
  }
  if (!state.notices) state.notices = [];
  state.notices.push(notice);
  return '登记待认领通知 ' + id + '，未变更航段或作业分工';
}

function claimNotice(notice, command, actor, at, core) {
  core.requireThat(notice.status !== 'resolved', '通知已办结');
  const owner = core.text(command.owner || actor.id, '通知认领人');
  if (notice.status === 'claimed' && notice.owner === owner) return null;
  const earlier = notice.claimedAt || notice.receivedAt;
  core.requireThat(Date.parse(at) >= Date.parse(earlier), '认领早于上次通知记录');
  if (notice.status === 'claimed') {
    core.permission(actor.role === 'supervisor' || notice.owner === actor.id);
    core.text(command.reason, '改派通知的依据');
  }
  notice.status = 'claimed';
  notice.claimedAt = at;
  notice.owner = owner;
  return (
    '通知 ' +
    notice.id +
    ' 由 ' +
    owner +
    ' 认领' +
    (command.reason ? '，依据 ' + command.reason : '')
  );
}

function resolveNotice(state, notice, command, actor, at, core) {
  const flightId = core.text(command.flightId, '核实航段');
  const reason = core.text(command.reason, '核实依据');
  const disposition = command.disposition || 'apply';
  core.requireThat(disposition === 'apply' || disposition === 'superseded', '通知销项方式无效');
  if (notice.status === 'resolved') {
    core.requireThat((notice.disposition || 'apply') === disposition, '该通知已按其他方式销项');
    core.requireThat(
      notice.flightId === flightId && notice.resolution === reason,
      '该通知已按其他依据或航段销项'
    );
    return null;
  }
  core.requireThat(notice.status === 'claimed', '请先认领这条通知');
  core.permission(actor.id === notice.owner || actor.role === 'supervisor');
  core.requireThat(Date.parse(at) >= Date.parse(notice.claimedAt), '销项早于认领');
  const flight = matchingFlights(state.flights, notice).find((item) => item.id === flightId);
  core.requireThat(flight, '所选航段不符合已知的航班号、日期、方向或次序');
  const amendment = { type: 'changeFlight', flightId };
  if (notice.stand != null) amendment.stand = notice.stand;
  if (notice.scheduledAt != null) amendment.scheduledAt = notice.scheduledAt;
  let changed = [];
  if (disposition === 'apply' && (amendment.stand != null || amendment.scheduledAt != null)) {
    // Use the actual time the source information was received. Late
    // clarification cannot overwrite a newer stand or schedule notification.
    const update = core.changeFlight(state, amendment, notice.receivedAt);
    if (update) changed = update.changed;
  }
  notice.status = 'resolved';
  notice.flightId = flight.id;
  notice.resolution = reason;
  notice.disposition = disposition;
  notice.resolvedAt = at;
  notice.resolvedBy = actor.id;
  return {
    changed,
    detail: '通知 ' + notice.id + ' 已核实至航段 ' + flight.id + '，依据 ' + reason
  };
}

function receive(state, command, actor, at, core) {
  if (command.type === 'registerNotice') return registerNotice(state, command, actor, at, core);
  const notice = core.lookup(state.notices || [], command.noticeId, '待核通知');
  if (command.type === 'claimNotice') return claimNotice(notice, command, actor, at, core);
  return resolveNotice(state, notice, command, actor, at, core);
}

module.exports = {
  receive,
  projectNotices,
  validateNotices
};
