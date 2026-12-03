'use strict';

const conditions = require('./assignment-conditions.cjs');
const roster = require('./roster-amendments.cjs');
const notices = require('./notice-desk.cjs');
const gapDesk = require('./gap-followup.cjs');
const shifts = require('./shift-register.cjs');
const worksites = require('./worksite-moves.cjs');
const handoverDesk = require('./handover-coordination.cjs');
const caseCore = {
  requireThat,
  permission,
  time,
  text,
  date,
  lookup,
  changeFlight,
  gaps,
  context,
  feasible
};
const STATUS = new Set(['planned', 'running', 'paused', 'closing', 'done', 'cancelled']);
const ACTIVE = new Set(['running', 'paused', 'closing']);
const CLOSED = new Set(['done', 'cancelled']);
const WRITE_ROLES = new Set(['dispatcher', 'supervisor']);
const KNOWN_ROLES = new Set(['dispatcher', 'supervisor', 'crew', 'viewer']);
const forbiddenNames = new Set(['__proto__', 'prototype', 'constructor']);
const isMap = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const validText = (value) =>
  typeof value === 'string' &&
  value.trim().length > 0 &&
  value.length <= 250 &&
  !forbiddenNames.has(value);
const list = (value) => Array.isArray(value) && value.length <= 10000;
const iso = (value) => new Date(value).toISOString();
const ms = (value) => (value === null || value === undefined ? NaN : Date.parse(value));
const sameTime = (a, b) => a === b || (a == null && b == null) || ms(a) === ms(b);
const emptyState = () => ({
  flights: [],
  tasks: [],
  staff: [],
  routes: [],
  templates: [],
  history: []
});
function requireThat(ok, message) {
  if (!ok) throw new Error(message);
}
function permission(ok) {
  if (!ok) {
    const e = new Error('当前账号无该业务对象的操作权限');
    e.code = 'DENIED';
    throw e;
  }
}
function text(value, label) {
  requireThat(validText(value), label + '必须是非空短文本');
  return value;
}
function time(value, label) {
  // Local clock strings without an offset are ambiguous across hosts.
  requireThat(
    typeof value === 'string' &&
      /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(
        value
      ) &&
      Number.isFinite(ms(value)),
    label + '须为带日期与时区的时刻'
  );
  date(value.slice(0, 10), label);
  return ms(value);
}
function date(value, label) {
  requireThat(
    typeof value === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(value) &&
      Number.isFinite(Date.parse(value + 'T00:00:00Z')) &&
      iso(value + 'T00:00:00Z').slice(0, 10) === value,
    label + '日期无效'
  );
}
function span(from, to, label) {
  requireThat(time(from, label) < time(to, label), label + '结束须晚于开始');
}
function lookup(arr, id, label) {
  const value = arr.find((x) => x.id === id);
  requireThat(value, label + '不存在');
  return value;
}
function unique(keys, message) {
  requireThat(keys.length === new Set(keys).size, message);
}
function validateNeeds(value) {
  requireThat(isMap(value) && Object.keys(value).length <= 100, '岗位需求须为岗位与人数的对应表');
  for (const [role, count] of Object.entries(value)) {
    text(role, '岗位');
    requireThat(Number.isInteger(count) && count > 0 && count <= 100, '各岗人数须为1至100的整数');
  }
}
function overlap(a, b, c, d) {
  return a < d && c < b;
}
function index(items, label) {
  const byId = new Map();
  for (const item of items) {
    requireThat(isMap(item), label + '格式无效');
    text(item.id, label + '标识');
    requireThat(!byId.has(item.id), '重复' + label + '标识');
    byId.set(item.id, item);
  }
  return byId;
}
function acyclic(items, label) {
  const graph = new Map(items.map((t) => [t.id, t.dependsOn || []]));
  const visiting = new Set(),
    done = new Set();
  function visit(id) {
    if (done.has(id)) return;
    requireThat(graph.has(id), label + '引用不存在');
    requireThat(!visiting.has(id), label + '存在循环');
    visiting.add(id);
    for (const parent of graph.get(id)) visit(parent);
    visiting.delete(id);
    done.add(id);
  }
  for (const id of graph.keys()) visit(id);
}
function validateFlight(f) {
  text(f.id, '航段标识');
  text(f.number, '航班号');
  date(f.date, '运行日期');
  requireThat(['arrival', 'departure'].includes(f.direction), '方向须为arrival或departure');
  if (f.stand != null) text(f.stand, '机位');
  if (f.scheduledAt != null) time(f.scheduledAt, '计划时刻');
  if (f.lastTimeChangeAt != null) time(f.lastTimeChangeAt, '上次有效改时时刻');
  if (f.cancellation != null) {
    const entry = f.cancellation;
    requireThat(isMap(entry), '航段撤销决定无效');
    time(entry.at, '航段撤销时刻');
    text(entry.by, '航段撤销确认人');
    text(entry.reason, '航段撤销原因');
    for (const key of ['changed', 'preserved', 'shared']) {
      requireThat(list(entry[key]) && entry[key].every(validText), '航段撤销范围无效');
    }
  }
}
function validateTask(t, flights, people) {
  text(t.id, '作业标识');
  text(t.name, '作业名称');
  text(t.owner, '跟办责任');
  requireThat(flights.has(t.flightId), '航段不存在');
  if (t.linkedFlightIds != null) {
    requireThat(
      list(t.linkedFlightIds) &&
        t.linkedFlightIds.every((id) => flights.has(id) && id !== t.flightId),
      '共用航段无效'
    );
    unique(t.linkedFlightIds, '共用航段重复');
  }
  if (t.occurrence != null) text(t.occurrence, '作业次序');
  if (t.stand != null) text(t.stand, '机位');
  if (t.start != null || t.end != null) span(t.start, t.end, '作业计划');
  if (t.latestEnd != null) time(t.latestEnd, '最晚完成');
  conditions.validateMissingLimitPolicy(t.missingLimitPolicy);
  if (t.earliestStart != null) time(t.earliestStart, '最早开始');
  requireThat(list(t.dependsOn), '作业前序格式不正确');
  unique(t.dependsOn, '前序重复');
  validateNeeds(t.needs);
  requireThat(STATUS.has(t.status), '作业进度无效');
  requireThat(list(t.assignments), '分工格式无效');
  const seats = new Map();
  for (const assignment of t.assignments) {
    requireThat(
      isMap(assignment) &&
        people.has(assignment.staffId) &&
        Object.hasOwn(t.needs, assignment.role),
      '分工中的人员或岗位无效'
    );
    seats.set(assignment.role, (seats.get(assignment.role) || 0) + 1);
    requireThat(seats.get(assignment.role) <= t.needs[assignment.role], '已派超过岗位需求');
    for (const field of ['ackAt', 'arrivedAt', 'assignedAt', 'takeoverAt'])
      if (assignment[field] != null) time(assignment[field], field);
    if (assignment.ackAt && assignment.arrivedAt)
      requireThat(ms(assignment.arrivedAt) >= ms(assignment.ackAt), '到位早于知悉');
  }
  unique(
    t.assignments.map((a) => a.staffId),
    '一人不能同时占两个名额'
  );
  for (const field of [
    'actualStart',
    'actualEnd',
    'cancelledAt',
    'releasedAt',
    'lastProgressAt',
    'observedStart'
  ])
    if (t[field] != null) time(t[field], field);
  if (t.actualStart && t.actualEnd)
    requireThat(ms(t.actualStart) <= ms(t.actualEnd), '完工早于开工');
  if (ACTIVE.has(t.status) || t.status === 'done')
    requireThat(t.actualStart, '在办或完成作业须有实际开工时刻');
  if (ACTIVE.has(t.status)) {
    requireThat(
      t.actualStand &&
        Object.keys(t.needs).length > 0 &&
        Object.entries(t.needs).every(([role, count]) => seats.get(role) === count),
      '在办作业的实际位置或已派岗位不完整'
    );
    requireThat(!t.actualEnd, '在办作业与实际结束相冲突');
  }
  if (t.status === 'done') requireThat(t.actualEnd, '完成作业须有实际结束时刻');
  if (t.status === 'closing' || t.status === 'cancelled')
    requireThat(t.cancelledAt, '撤销作业须有撤销时刻');
  if (t.status === 'planned')
    requireThat(!t.actualStart && !t.actualEnd, '待开始作业不可含开工实绩');
  if (t.worked != null) {
    requireThat(list(t.worked), '已做分段格式无效');
    for (const block of t.worked) {
      requireThat(
        isMap(block) && people.has(block.staffId) && Object.hasOwn(t.needs, block.role),
        '历史分段人员或岗位无效'
      );
      text(block.stand, '历史工作地点');
      requireThat(time(block.to, '分段结束') >= time(block.from, '分段开始'), '分段顺序无效');
    }
  }
  if (t.relocations != null) {
    requireThat(list(t.relocations), '地点变更资料无效');
    for (const loc of t.relocations) {
      requireThat(people.has(loc.staffId), '变更人员无效');
      text(loc.stand, '原地点');
      time(loc.at, '改位通知');
    }
  }
  if (t.feedback != null) {
    requireThat(list(t.feedback), '现场反馈资料无效');
    for (const fb of t.feedback) {
      requireThat(
        [
          'ack',
          'depart',
          'locate',
          'arrive',
          'start',
          'pause',
          'resume',
          'finish',
          'release'
        ].includes(fb.action),
        '反馈类别无效'
      );
      text(fb.actor, '报告人');
      time(fb.at, '现场时刻');
      requireThat(fb.staffId == null || people.has(fb.staffId), '反馈执行人无效');
    }
  }
  if (t.exceptions != null) requireThat(list(t.exceptions), '复核记录格式无效');
  if (t.latestArrival != null) time(t.latestArrival, '最晚到位');
  if (t.externalPrerequisites != null) {
    requireThat(list(t.externalPrerequisites), '外部前序格式无效');
    for (const pre of t.externalPrerequisites) {
      text(pre.name, '外部前序');
      text(pre.owner, '前序责任');
      if (pre.expectedAt) time(pre.expectedAt, '预计完成');
      if (pre.confirmedAt) time(pre.confirmedAt, '实际完成');
    }
    unique(
      t.externalPrerequisites.map((pre) => pre.name),
      '外部前序名称重复'
    );
  }
  if (t.handover != null) {
    requireThat(isMap(t.handover), '交接格式无效');
    for (const [kind, offer] of Object.entries(t.handover)) {
      requireThat(['execution', 'gap'].includes(kind) && isMap(offer), '交接种类无效');
      text(offer.to, '接手方');
      text(offer.from, '交出方');
      time(offer.at, '拟交接');
      if (offer.completedWork) text(offer.completedWork, '已做部分');
      if (offer.remainingWork) text(offer.remainingWork, '待做部分');
      if (offer.toShiftId != null) text(offer.toShiftId, '接收班次');
      if (offer.fromShiftId != null) text(offer.fromShiftId, '交出班次');
      if (offer.reason != null) text(offer.reason, '改投依据');
      if (offer.coordinationSince != null) {
        requireThat(
          time(offer.coordinationSince, '原交接提出时刻') <= ms(offer.at),
          '原交接提出时刻无效'
        );
      }
      if (offer.nextCheckAt != null)
        requireThat(time(offer.nextCheckAt, '下次回查') >= ms(offer.at), '回查早于交班提出时点');
      if (offer.acceptedAt != null)
        requireThat(time(offer.acceptedAt, '接手时刻') >= ms(offer.at), '实际接手早于提出');
    }
  }
}
function validateStructure(s) {
  requireThat(isMap(s), '班次资料格式无效');
  for (const key of ['flights', 'tasks', 'staff', 'routes', 'history'])
    requireThat(
      list(s[key]) || (key === 'history' && Array.isArray(s[key])),
      '缺少或超量的资料 ' + key
    );
  if (s.asOf != null) time(s.asOf, '班次当前时刻');
  const flights = index(s.flights, '航段'),
    people = index(s.staff, '人员');
  index(s.tasks, '作业');
  for (const f of s.flights) validateFlight(f);
  unique(
    s.flights.map((f) => JSON.stringify([f.date, f.number, f.direction, f.leg || ''])),
    '航段业务身份重复，重复航段请提供独立leg'
  );
  for (const p of s.staff) {
    roster.checkStatus(p);
    if (p.conditionsRevisedAt != null) time(p.conditionsRevisedAt, '人员条件核实时刻');
    text(p.name, '姓名');
    text(p.team, '所属班组');
    if (p.stand != null) text(p.stand, '出发地点');
    if (p.availabilityStatus === 'unknown' && (!p.availableFrom || !p.availableTo)) {
      if (p.availableFrom != null) time(p.availableFrom, '人员可用起点');
      if (p.availableTo != null) time(p.availableTo, '人员可用终点');
    } else {
      span(p.availableFrom, p.availableTo, '人员可用区间');
    }
    requireThat(list(p.skills) && list(p.absences), '资格与缺勤格式无效');
    for (const q of p.skills) {
      text(q.role, '资格岗位');
      span(q.from, q.to, '岗位资格');
      if (q.flightNumbers != null)
        requireThat(list(q.flightNumbers) && q.flightNumbers.every(validText), '授权航班范围无效');
    }
    for (const x of p.absences) {
      time(x.from, '缺勤开始');
      if (x.to != null) span(x.from, x.to, '缺勤时段');
    }
    if (p.positions != null) {
      requireThat(list(p.positions), '人员反馈地点格式无效');
      for (const pos of p.positions) {
        time(pos.at, '地点反馈时刻');
        text(pos.stand, '现场位置');
      }
    }
    if (p.movement) {
      requireThat(
        s.tasks.some((t) => t.id === p.movement.taskId),
        '在途作业不存在'
      );
      time(p.movement.from, '出发时刻');
      if (p.movement.holdFrom) time(p.movement.holdFrom, '位置待核时刻');
    }
    if (p.present != null) requireThat(typeof p.present === 'boolean', '人员到岗标记无效');
  }
  for (const r of s.routes) {
    text(r.from, '转场起点');
    text(r.to, '转场终点');
    requireThat(
      Number.isFinite(r.minutes) && r.minutes >= 0 && r.minutes <= 1440,
      '转场用时须为非负分钟'
    );
  }
  unique(
    s.routes.map((r) => JSON.stringify([r.from, r.to])),
    '转场方向重复'
  );
  for (const t of s.tasks) validateTask(t, flights, people);
  unique(
    s.tasks.map((t) => JSON.stringify([t.flightId, t.name, t.occurrence || ''])),
    '同一航段同名作业须提供独立次序'
  );
  acyclic(s.tasks, '作业前序');
  const templates = s.templates || [];
  requireThat(list(templates), '模板格式无效');
  index(templates, '作业模板');
  for (const t of templates) {
    conditions.validateMissingLimitPolicy(t.missingLimitPolicy);
    text(t.name, '作业名称');
    requireThat(['arrival', 'departure'].includes(t.direction), '模板方向无效');
    requireThat(
      Number.isInteger(t.startOffsetMinutes) &&
        Number.isInteger(t.endOffsetMinutes) &&
        t.endOffsetMinutes > t.startOffsetMinutes,
      '模板时间偏移无效'
    );
    requireThat(!t.dependsOn || list(t.dependsOn), '模板前序无效');
    validateNeeds(t.needs);
    for (const id of t.dependsOn || [])
      requireThat(
        templates.some((p) => p.id === id && p.direction === t.direction),
        '模板前序方向不一致'
      );
  }
  acyclic(templates, '作业模板');
  for (const h of s.history) {
    requireThat(
      isMap(h) &&
        validText(h.type) &&
        validText(h.actor) &&
        typeof h.detail === 'string' &&
        h.detail.length <= 2000,
      '历史记录无效'
    );
    time(h.at, '操作时刻');
    if (h.recordedAt != null) time(h.recordedAt, '登记时刻');
  }
  if (s.reports != null) {
    requireThat(list(s.reports), '结算快照格式无效');
    index(s.reports, '结算');
    for (const r of s.reports) {
      text(r.actor, '结账操作人');
      time(r.asOf, '结算截止');
      time(r.recordedAt, '登记时刻');
      requireThat(
        list(r.rows) &&
          isMap(r.summary) &&
          r.rows.length === r.summary.total &&
          r.summary.done + r.summary.cancelled + r.summary.open === r.summary.total,
        '快照合计无效'
      );
    }
  }
  notices.validateNotices(s, caseCore);
  for (const task of s.tasks) {
    gapDesk.validate(task, caseCore);
    shifts.validateScope(task, s, caseCore);
    worksites.validate(task, s, caseCore);
    handoverDesk.validate(task, s, caseCore);
  }
  return s;
}
function occupancy(task, now, staffId) {
  const takeover = task.assignments?.find((a) => a.staffId === staffId)?.takeoverAt;
  if (CLOSED.has(task.status)) {
    // Completed work still proves a person's previous location for the next trip.
    if (!task.actualStart || !(task.actualEnd || task.releasedAt)) return null;
    return {
      start: ms(takeover || task.actualStart),
      end: ms(task.actualEnd || task.releasedAt),
      stand: task.actualStand || task.stand
    };
  }
  if (!task.start || !task.end) return null;
  const active = ACTIVE.has(task.status);
  const start = active ? ms(takeover || task.actualStart) : ms(task.start);
  const plannedEnd = ms(task.end);
  const end =
    active &&
    (task.status === 'closing' ||
      task.status === 'paused' ||
      task.needsEstimate ||
      plannedEnd <= now)
      ? Infinity
      : plannedEnd;
  return { start, end, stand: active ? task.actualStand || task.stand : task.stand };
}
function context(s) {
  const staff = new Map(s.staff.map((p) => [p.id, p])),
    flights = new Map(s.flights.map((f) => [f.id, f])),
    tasks = new Map(s.tasks.map((t) => [t.id, t]));
  const routes = new Map(s.routes.map((r) => [JSON.stringify([r.from, r.to]), r.minutes]));
  const calendar = new Map(s.staff.map((p) => [p.id, []]));
  for (const t of s.tasks) {
    for (const a of t.assignments) calendar.get(a.staffId)?.push(t);
    for (const [i, part] of (t.worked || []).entries()) {
      calendar.get(part.staffId)?.push({
        id: t.id + '#' + i,
        status: 'done',
        actualStart: part.from,
        actualEnd: part.to,
        actualStand: part.stand
      });
    }
  }
  return { staff, flights, tasks, routes, calendar };
}
function coverage(intervals, start, end) {
  const sorted = [...intervals].sort((a, b) => ms(a.from) - ms(b.from));
  let current = start;
  for (const item of sorted) {
    if (ms(item.from) > current) break;
    current = Math.max(current, ms(item.to));
    if (current >= end) return true;
  }
  return false;
}
function feasible(s, t, p, role, ctx = context(s), opt = {}) {
  const reasons = conditions.missingLimitReasons(t, opt.preserveBooking);
  if (!Object.hasOwn(t.needs, role)) return ['作业无该岗位'];
  if (!t.start || !t.end) return ['作业时段待核'];
  if (!t.stand) reasons.push('作业地点待核');
  const start = opt.start ?? ms(t.start),
    end = opt.end ?? ms(t.end);
  if (!(end > start)) return ['所需时段无效'];
  if (p.availabilityStatus === 'unknown') reasons.push('可用时段待核');
  else if (ms(p.availableFrom) > start || ms(p.availableTo) < end)
    reasons.push('超出已核实在岗时段');
  if (p.present !== true && !(opt.preserveBooking && p.present == null)) reasons.push('到岗待核');
  if (p.absences.some((x) => overlap(start, end, ms(x.from), x.to ? ms(x.to) : Infinity)))
    reasons.push('与已知缺勤时段重叠');
  else if (p.absences.some((x) => x.returnPending && x.to && end > ms(x.to)))
    reasons.push('返岗待核');
  if (p.movement?.holdFrom && end > ms(p.movement.holdFrom)) reasons.push('在途人员位置待核');
  const flight = ctx.flights.get(t.flightId);
  const matchingSkills = authorizations(p, role, flight);
  const qualified = coverage(matchingSkills, start, end);
  if (opt.qualification) opt.qualification.covered = p.skillStatus === 'unknown' ? null : qualified;
  if (p.skillStatus === 'unknown') reasons.push('岗位资格或专项授权待核');
  else if (!qualified) reasons.push('岗位资格或专项授权未覆盖全段');
  if (t.latestEnd && end > ms(t.latestEnd)) reasons.push('预计完成晚于最晚完成要求');
  if (t.earliestStart && start < ms(t.earliestStart)) reasons.push('早于允许开始时刻');
  for (const pre of t.externalPrerequisites || []) {
    if (!(pre.confirmedAt || pre.expectedAt)) reasons.push('外部前序待核 ' + pre.name);
    else if (ms(pre.confirmedAt || pre.expectedAt) > start)
      reasons.push(
        conditions.delayedPredecessor(
          '外部前序晚于开工 ' + pre.name,
          ms(pre.confirmedAt || pre.expectedAt),
          start,
          end,
          t.latestEnd
        )
      );
  }
  for (const depId of t.dependsOn) {
    const dep = ctx.tasks.get(depId);
    if (
      !dep ||
      (!dep.actualEnd && !dep.end) ||
      dep.status === 'cancelled' ||
      dep.status === 'closing'
    )
      reasons.push('前序待核 ' + depId);
    else if (ms(dep.actualEnd || dep.end) > start) {
      reasons.push(
        conditions.delayedPredecessor(
          '前序晚于计划开工 ' + depId,
          ms(dep.actualEnd || dep.end),
          start,
          end,
          t.latestEnd
        )
      );
    }
  }
  let before = null,
    after = null;
  const now = ms(s.asOf);
  for (const other of ctx.calendar.get(p.id) || []) {
    if (other.id === t.id) continue;
    const span = occupancy(other, now, p.id);
    if (!span) continue;
    if (overlap(start, end, span.start, span.end))
      reasons.push(
        '作业时间冲突 ' +
          other.id +
          (Number.isFinite(span.end) && span.start < start
            ? '，最少晚' + Math.ceil((span.end - start) / 60000) + '分钟'
            : '')
      );
    else if (span.end <= start && (!before || span.end > before.end))
      before = { ...span, task: other };
    else if (span.start >= end && (!after || span.start < after.start))
      after = { ...span, task: other };
  }
  // A verified arrival at shift start supersedes the previous day's final location.
  if (before && before.end < ms(p.availableFrom)) before = null;
  for (const pos of p.positions || []) {
    const seen = ms(pos.at);
    if (seen <= start && seen >= ms(p.availableFrom) && (!before || seen > before.end))
      before = { end: seen, stand: pos.stand };
  }
  const reroute = t.relocations?.find((x) => x.staffId === p.id);
  if (reroute && (!before || ms(reroute.at) >= before.end))
    before = { end: ms(reroute.at), stand: reroute.stand };
  const arrivalLimit = conditions.arrivalDeadline(t, start, {
    actual: opt.start !== undefined,
    preserveBooking: opt.preserveBooking && t.missingLimitPolicy === undefined
  });
  const inbound = conditions.travelLeg(
    ctx.routes,
    before ? before.stand : p.stand,
    t.stand,
    before ? before.end : p.availabilityStatus === 'unknown' ? NaN : ms(p.availableFrom),
    arrivalLimit,
    before?.task?.id
  );
  conditions.appendTravelReason(inbound, '前段', reasons);
  if (opt.travel) opt.travel.inbound = inbound;
  if (after) {
    const next = after.task;
    const deadline = conditions.arrivalDeadline(next, after.start, {
      preserveBooking: opt.preserveBooking && next.missingLimitPolicy === undefined
    });
    const outbound = conditions.travelLeg(ctx.routes, t.stand, after.stand, end, deadline, next.id);
    conditions.appendTravelReason(outbound, '后段', reasons);
    if (opt.travel) opt.travel.outbound = outbound;
  }
  return [...new Set(reasons)];
}
function validate(s, options = {}) {
  validateStructure(s);
  const ctx = context(s);
  validateActualOccupations(ctx);
  for (const t of s.tasks.filter((x) => x.status === 'planned')) {
    for (const a of t.assignments) {
      const reasons = feasible(s, t, ctx.staff.get(a.staffId), a.role, ctx, {
        preserveBooking: options.recorded === true
      });
      requireThat(!reasons.length, '导入派工不可执行 ' + t.id + '：' + reasons.join('、'));
    }
  }
  return true;
}
function validateActualOccupations(ctx) {
  for (const [person, calendar] of ctx.calendar) {
    const intervals = [];
    for (const t of calendar) {
      if (!t.actualStart) continue;
      const start = ms(
        t.assignments?.find((a) => a.staffId === person)?.takeoverAt || t.actualStart
      );
      const end = t.actualEnd ? ms(t.actualEnd) : Infinity;
      if (end > start) intervals.push({ start, end });
    }
    intervals.sort((a, b) => a.start - b.start);
    for (let i = 1; i < intervals.length; i++)
      requireThat(
        intervals[i - 1].end <= intervals[i].start,
        '人员' + person + '存在相互重叠的实际执行时段'
      );
  }
}
function gaps(t) {
  const out = {};
  for (const [role, count] of Object.entries(t.needs))
    out[role] =
      CLOSED.has(t.status) || t.status === 'closing'
        ? 0
        : Math.max(0, count - t.assignments.filter((a) => a.role === role).length);
  return out;
}
function authorizations(person, role, flight) {
  return person.skills.filter(
    (entry) =>
      entry.role === role && (!entry.flightNumbers || entry.flightNumbers.includes(flight?.number))
  );
}
function missing(t) {
  return Object.values(gaps(t)).reduce((a, b) => a + b, 0);
}
function summary(tasks) {
  const done = tasks.filter((t) => t.status === 'done').length,
    cancelled = tasks.filter((t) => t.status === 'cancelled').length;
  return {
    total: tasks.length,
    done,
    cancelled,
    open: tasks.length - done - cancelled,
    gaps: tasks.reduce((n, t) => n + missing(t), 0)
  };
}
function crewStaff(s, actor) {
  return new Set(
    s.staff
      .filter((p) =>
        actor.staffId ? p.id === actor.staffId : !!actor.team && p.team === actor.team
      )
      .map((p) => p.id)
  );
}
function view(s, actor = { role: 'viewer' }, options = {}) {
  const reviewAt = options.reviewAt || s.asOf || new Date().toISOString();
  requireThat(KNOWN_ROLES.has(actor.role), '无查看权限');
  const crew = actor.role === 'crew',
    permitted = crew ? crewStaff(s, actor) : null;
  const visibleTasks = crew
    ? s.tasks.filter(
        (t) =>
          t.assignments.some((a) => permitted.has(a.staffId)) ||
          permitted.has(t.handover?.execution?.to) ||
          (t.worked || []).some((x) => permitted.has(x.staffId)) ||
          s.staff.some((p) => permitted.has(p.id) && p.movement?.taskId === t.id)
      )
    : s.tasks;
  const visibleFlights = new Set(
    visibleTasks.flatMap((t) => [t.flightId, ...(t.linkedFlightIds || [])])
  );
  const ctx = context(s);
  const tasks = visibleTasks.map((t) => {
    const projected = structuredClone(t);
    projected.gaps = gaps(t);
    projected.candidates = {};
    projected.scopeShiftId = shifts.scopeOf(t);
    if (!crew) projected.gapFollowups = gapDesk.project(t, projected.gaps, reviewAt);
    projected.warnings = [];
    if (!crew) {
      projected.handoverEscalation = handoverDesk.project(t, ctx.staff, reviewAt);
      if (projected.handoverEscalation) {
        projected.warnings.push(handoverDesk.warnings(projected.handoverEscalation));
      }
    }
    if (t.pendingSiteChange) projected.warnings.push('在办地点待核，须核实留在原位或实际转场');
    if (!t.stand) projected.warnings.push('机位待核');
    if (!t.start || !t.end) projected.warnings.push('工作时段待核');
    if (!Object.keys(t.needs).length) projected.warnings.push('岗位名额待核');
    if (t.needsEstimate) projected.warnings.push('剩余工作结束时刻待核');
    if (ACTIVE.has(t.status)) {
      for (const a of t.assignments) {
        const p = ctx.staff.get(a.staffId),
          now = ms(s.asOf) || ms(t.actualStart);
        if (
          p.absences.some((x) => ms(x.from) <= now && (x.returnPending || !x.to || ms(x.to) > now))
        )
          projected.warnings.push('执行人' + a.staffId + '缺勤，须核实现场接续');
        if (p.conditionsRevisedAt && ms(p.conditionsRevisedAt) >= ms(t.actualStart)) {
          const end = ms(t.end);
          const start = Math.max(now, ms(a.takeoverAt || t.actualStart));
          if (
            p.skillStatus === 'unknown' ||
            p.availabilityStatus === 'unknown' ||
            p.present !== true ||
            start >= end ||
            ms(p.availableFrom) > start ||
            ms(p.availableTo) < end ||
            !coverage(authorizations(p, a.role, ctx.flights.get(t.flightId)), start, end)
          ) {
            projected.warnings.push('执行人' + a.staffId + '条件已变，保留实绩并核实剩余工作接续');
          }
        }
      }
    }
    projected.timeLimits = conditions.effectiveLimits(t);
    if (t.status === 'planned')
      projected.warnings.push(...conditions.missingLimitReasons(t, false));
    if (!crew && t.status === 'planned') {
      for (const role of Object.keys(t.needs)) {
        projected.candidates[role] = s.staff
          .map((p) => {
            const travel = { inbound: null, outbound: null };
            const qualification = {
              role,
              covered: null,
              taskStart: t.start || null,
              taskEnd: t.end || null,
              dutyFrom: p.availableFrom,
              dutyTo: p.availableTo
            };
            const reasons = feasible(s, t, p, role, ctx, { travel, qualification });
            const existing = t.assignments.find((a) => a.staffId === p.id);
            if (existing && existing.role !== role) reasons.push('已在本项占用其他岗位');
            const decision =
              reasons.length === 0
                ? 'eligible'
                : reasons.every((r) => r.includes('待核'))
                  ? 'pending'
                  : 'ineligible';
            return {
              staffId: p.id,
              name: p.name,
              eligible: decision === 'eligible',
              decision,
              status: decision,
              reasons,
              travel,
              qualification
            };
          })
          .sort(
            (a, b) => Number(b.eligible) - Number(a.eligible) || a.staffId.localeCompare(b.staffId)
          );
      }
    }
    if (crew) {
      projected.assignments = projected.assignments.filter((a) => permitted.has(a.staffId));
      projected.worked = (projected.worked || []).filter((x) => permitted.has(x.staffId));
      projected.feedback = (projected.feedback || []).filter(
        (x) => permitted.has(x.staffId) || x.actor === actor.id
      );
      if (projected.handover?.execution && !permitted.has(projected.handover.execution.to))
        delete projected.handover.execution;
      if (projected.handover) delete projected.handover.gap;
      projected.warnings = projected.warnings.filter(
        (x) =>
          !x.startsWith('执行人') ||
          [...permitted].some(
            (id) => x.startsWith('执行人' + id + '缺勤') || x.startsWith('执行人' + id + '条件已变')
          )
      );
      if (projected.siteMoves)
        projected.siteMoves = projected.siteMoves
          .filter((x) => x.staffIds.some((id) => permitted.has(id)))
          .map((x) => ({ ...x, staffIds: x.staffIds.filter((id) => permitted.has(id)) }));
      delete projected.handoverCoordination;
      delete projected.scopePeople;
      delete projected.shiftArchive;
      delete projected.siteDecisions;
      delete projected.gapReviews;
      delete projected.relocations;
      delete projected.exceptions;
    }
    return projected;
  });
  const flights = structuredClone(
    crew ? s.flights.filter((f) => visibleFlights.has(f.id)) : s.flights
  );
  if (crew) {
    const ownTasks = new Set(visibleTasks.map((task) => task.id));
    for (const flight of flights) {
      if (!flight.cancellation) continue;
      for (const key of ['changed', 'shared', 'preserved']) {
        flight.cancellation[key] = flight.cancellation[key].filter((id) => ownTasks.has(id));
      }
    }
  }
  return {
    flights,
    staff: structuredClone(crew ? s.staff.filter((p) => permitted.has(p.id)) : s.staff),
    notices: crew ? [] : notices.projectNotices(s),
    shiftScopes: crew ? [] : shifts.scopesOf(s),
    routes: crew ? [] : structuredClone(s.routes),
    tasks,
    history: crew ? [] : structuredClone(s.history),
    reports: crew ? [] : structuredClone(s.reports || []),
    summary: summary(visibleTasks),
    asOf: s.asOf || null
  };
}
function record(s, cmd, actor, at, detail, extra = {}) {
  const h = {
    type: cmd.type,
    actor: actor.id,
    at,
    recordedAt: new Date().toISOString(),
    detail,
    ...extra
  };
  for (const k of ['taskId', 'flightId', 'staffId', 'noticeId']) if (cmd[k]) h[k] = cmd[k];
  h.summary = summary(s.tasks);
  s.history.push(h);
}
function same(a, b) {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}
function createTask(s, raw) {
  requireThat(isMap(raw), '缺少作业');
  const t = {
    ...structuredClone(raw),
    stands: undefined,
    owner: raw.owner || '当班调度',
    needs: raw.needs || {},
    status: raw.status || 'planned',
    assignments: raw.assignments || [],
    dependsOn: raw.dependsOn || [],
    handover: raw.handover || {}
  };
  delete t.stands;
  for (const key of [
    'scopePeople',
    'handoverCoordination',
    'shiftArchive',
    'siteMoves',
    'siteDecisions',
    'gapReviews',
    'pendingSiteChange'
  ]) {
    requireThat(
      t[key] == null || (Array.isArray(t[key]) && t[key].length === 0),
      '新增作业不能自带处置历史'
    );
  }
  requireThat(
    t.status === 'planned' &&
      t.assignments.length === 0 &&
      !t.actualStart &&
      !t.actualEnd &&
      !t.worked?.length &&
      !t.feedback?.length &&
      !Object.keys(t.handover).length,
    '新增作业须为未开工且待派'
  );
  const existing = s.tasks.find((x) => x.id === t.id);
  if (existing) {
    requireThat(
      existing.flightId === t.flightId &&
        existing.name === t.name &&
        (existing.occurrence || '') === (t.occurrence || '') &&
        same(existing.needs, t.needs) &&
        shifts.scopeOf(existing) === shifts.scopeOf(t) &&
        sameTime(existing.start, t.start) &&
        sameTime(existing.end, t.end) &&
        existing.stand === t.stand &&
        same(existing.dependsOn, t.dependsOn) &&
        sameTime(existing.latestArrival, t.latestArrival) &&
        sameTime(existing.latestEnd, t.latestEnd) &&
        same(conditions.effectiveLimits(existing), conditions.effectiveLimits(t)),
      '作业标识已存在且内容不同，需核实'
    );
    return false;
  }
  requireThat(
    !s.tasks.some(
      (x) =>
        x.flightId === t.flightId &&
        x.name === t.name &&
        (x.occurrence || '') === (t.occurrence || '')
    ),
    '相同作业已存在；独立追加须指定不同发生次序'
  );
  s.tasks.push(t);
  return true;
}
function upsertFlight(s, cmd) {
  const f = structuredClone(cmd.flight);
  requireThat(isMap(f), '缺少航段');
  validateFlight(f);
  requireThat(!f.cancellation, '新航段的撤销须由值班岗位另行确认');
  const old = s.flights.find((x) => x.id === f.id);
  if (old) {
    requireThat(
      ['number', 'date', 'direction', 'stand', 'leg'].every(
        (k) => (old[k] ?? null) === (f[k] ?? null)
      ) && sameTime(old.scheduledAt, f.scheduledAt),
      '航段资料不同，请明确变更对象'
    );
    return null;
  }
  s.flights.push(f);
  const templates = (s.templates || []).filter((x) => x.direction === f.direction);
  for (const t of templates) {
    const base = f.scheduledAt ? ms(f.scheduledAt) : null;
    createTask(s, {
      id: f.id + '/' + t.id,
      name: t.name,
      flightId: f.id,
      occurrence: t.id,
      stand: f.stand || null,
      start: base === null ? null : iso(base + t.startOffsetMinutes * 60000),
      end: base === null ? null : iso(base + t.endOffsetMinutes * 60000),
      missingLimitPolicy: structuredClone(t.missingLimitPolicy),
      needs: structuredClone(t.needs),
      owner: t.owner || '当班调度',
      dependsOn: (t.dependsOn || []).map((x) => f.id + '/' + x),
      templateId: t.id
    });
  }
  return '新增航段 ' + f.id + '，形成' + templates.length + '项作业';
}
function assignment(s, t, cmd, actor, at) {
  requireThat(t.status === 'planned', '仅待开工作业可普通定派');
  const p = lookup(s.staff, cmd.staffId, '人员'),
    role = text(cmd.role, '岗位');
  const existing = t.assignments.find((a) => a.staffId === p.id),
    target = t.assignments.find((a) => a.staffId === cmd.replaceStaffId && a.role === role);
  if (cmd.type === 'unassign') {
    if (!existing) return null;
    requireThat(existing.role === role, '撤回岗位不同');
    text(cmd.reason, '撤回原因');
    t.assignments = t.assignments.filter((a) => a !== existing);
    if (p.movement?.taskId === t.id) p.movement.holdFrom = p.movement.holdFrom || at;
    return '撤回 ' + p.id + ' 的' + role + '名额，原因 ' + cmd.reason;
  }
  if (existing && existing.role === role && (!cmd.replaceStaffId || cmd.replaceStaffId === p.id))
    return null;
  requireThat(!existing, '同一人不能占两个名额');
  if (cmd.replaceStaffId) requireThat(target, '被换人员已不是该名额负责人');
  requireThat(target || gaps(t)[role] > 0, '岗位无空额');
  const reasons = feasible(s, t, p, role);
  requireThat(!reasons.length, '不能定派：' + reasons.join('、'));
  if (target) {
    text(cmd.reason, '换人原因');
    t.assignments = t.assignments.filter((a) => a !== target);
    const old = lookup(s.staff, target.staffId, '被换人员');
    if (old.movement?.taskId === t.id) old.movement.holdFrom = old.movement.holdFrom || at;
  }
  t.assignments.push({ role, staffId: p.id, assignedAt: at, assignedBy: actor.id });
  return target
    ? '将' + role + '由' + target.staffId + '改派给' + p.id + '，原因 ' + cmd.reason
    : '确认' + p.id + '承担' + role;
}
function crewCanAct(s, t, actor, id) {
  if (actor.role !== 'crew') return true;
  const allowed = crewStaff(s, actor);
  if (id) return allowed.has(id) && t.assignments.some((a) => a.staffId === id);
  if (actor.staffId) return t.assignments.some((a) => a.staffId === actor.staffId);
  return t.assignments.some((a) => allowed.has(a.staffId));
}
function canRelease(t, at) {
  requireThat(!t.actualStart || ms(at) >= ms(t.actualStart), '结束早于开工');
  requireThat(!t.lastProgressAt || ms(at) >= ms(t.lastProgressAt), '实际时刻早于上一有效进度');
}
function progress(s, t, cmd, actor, at) {
  const action = cmd.action;
  requireThat(
    ['ack', 'depart', 'locate', 'arrive', 'start', 'pause', 'resume', 'finish', 'release'].includes(
      action
    ),
    '不支持的进度动作'
  );
  const memberId =
    cmd.staffId || actor.staffId || (t.assignments.length === 1 ? t.assignments[0].staffId : null);
  const locating =
    action === 'locate' && s.staff.some((p) => p.id === memberId && p.movement?.taskId === t.id);
  permission(
    crewCanAct(s, t, actor, cmd.staffId || null) || (locating && crewStaff(s, actor).has(memberId))
  );
  const feedback = t.feedback || [];
  if (
    feedback.some(
      (x) => x.action === action && sameTime(x.at, at) && (x.staffId || null) === (memberId || null)
    )
  )
    return null;
  if (action === 'depart' || action === 'locate') {
    const p = lookup(s.staff, memberId, '现场人员');
    if (action === 'depart') {
      requireThat(
        t.status === 'planned' &&
          t.stand &&
          t.assignments.some((a) => a.staffId === p.id && !a.arrivedAt),
        '仅待到位人员可反馈出发'
      );
      requireThat(!p.movement, '已有在途记录待核');
      p.movement = { taskId: t.id, from: at, destination: t.stand };
    } else {
      requireThat(locating, '没有本项在途记录');
      text(cmd.stand, '实际位置');
      requireThat(ms(at) >= ms(p.movement.holdFrom || p.movement.from), '定位早于在途事实');
      p.positions = p.positions || [];
      p.positions.push({ at, stand: cmd.stand });
      delete p.movement;
    }
  } else if (action === 'ack' || action === 'arrive') {
    requireThat(t.status === 'planned', '仅待开工分工可确认知悉或到场');
    requireThat(memberId && crewCanAct(s, t, actor, memberId), '须指定有权反馈的已派人员');
    const a = t.assignments.find((a) => a.staffId === memberId);
    requireThat(a, '只能为已派人员反馈');
    const key = action === 'ack' ? 'ackAt' : 'arrivedAt';
    if (a[key]) {
      requireThat(sameTime(a[key], at), '重复反馈时刻不同，须核实实际记录');
      return null;
    }
    if (action === 'ack' && a.arrivedAt) requireThat(ms(at) <= ms(a.arrivedAt), '知悉晚于到位');
    if (action === 'arrive' && a.ackAt) requireThat(ms(at) >= ms(a.ackAt), '到位早于知悉');
    a[key] = at;
    if (action === 'arrive') {
      requireThat(t.stand, '到位反馈须有核实地点');
      a.actualStand = t.stand;
      const p = lookup(s.staff, memberId, '人员');
      p.positions = p.positions || [];
      p.positions.push({ at, stand: t.stand });
      if (p.movement?.taskId === t.id) {
        requireThat(
          !p.movement.holdFrom && ms(at) >= ms(p.movement.from),
          '在途地点待核或到位早于出发'
        );
        delete p.movement;
      }
    }
  } else if (action === 'start') {
    requireThat(t.status === 'planned', '作业不在待开工状态');
    requireThat(Object.keys(t.needs).length > 0 && !missing(t), '条件或人员未齐');
    requireThat(
      t.assignments.every((a) => a.arrivedAt && ms(a.arrivedAt) <= ms(at)),
      '须各岗位人员实际到齐'
    );
    requireThat(
      t.dependsOn.every((id) =>
        s.tasks.some(
          (x) => x.id === id && x.status === 'done' && x.actualEnd && ms(x.actualEnd) <= ms(at)
        )
      ),
      '前序尚未实际完成'
    );
    requireThat(
      (t.externalPrerequisites || []).every((p) => p.confirmedAt && ms(p.confirmedAt) <= ms(at)),
      '外部前序尚未实际完成'
    );
    const ctx = context(s);
    const duration = ms(t.end) - ms(t.start);
    requireThat(Number.isFinite(duration) && duration > 0, '工作时长待核');
    for (const a of t.assignments) {
      const p = ctx.staff.get(a.staffId);
      const others = ctx.calendar.get(p.id) || [];
      requireThat(!others.some((x) => x.id !== t.id && ACTIVE.has(x.status)), '该人员仍有在办作业');
      const reasons = feasible(s, t, p, a.role, ctx, { start: ms(at), end: ms(at) + duration });
      requireThat(!reasons.length, '现场开工条件不满足：' + reasons.join('、'));
    }
    t.status = 'running';
    t.actualStart = at;
    t.actualStand = t.stand;
    t.lastProgressAt = at;
  } else {
    canRelease(t, at);
    const pairs = {
      pause: ['running', 'paused'],
      resume: ['paused', 'running'],
      finish: ['running', 'done'],
      release: ['closing', 'cancelled']
    };
    const [from, to] = pairs[action];
    requireThat(t.status === from, '当前进度不接受该动作');
    t.status = to;
    t.lastProgressAt = at;
    if (action === 'finish') t.actualEnd = at;
    if (action === 'release') {
      t.actualEnd = at;
      t.releasedAt = at;
    }
  }
  t.feedback = feedback;
  t.feedback.push({ action, at, actor: actor.id, staffId: memberId || null });
  return '现场反馈 ' + action + (memberId ? '，执行人 ' + memberId : '');
}
function cancel(s, t, cmd, at) {
  text(cmd.reason, '撤销原因');
  if (CLOSED.has(t.status) || t.status === 'closing') return null;
  requireThat(!t.lastProgressAt || ms(at) >= ms(t.lastProgressAt), '撤销早于现场事实');
  t.cancelledAt = at;
  t.cancelReason = cmd.reason;
  if (ACTIVE.has(t.status)) {
    t.status = 'closing';
    t.lastProgressAt = at;
    return '停止余项，保留已做实绩及收尾人员：' + cmd.reason;
  }
  for (const p of s.staff) if (p.movement?.taskId === t.id) p.movement.holdFrom = at;
  t.status = 'cancelled';
  return '撤销未开工作业：' + cmd.reason;
}
function changeFlight(s, cmd, at) {
  const f = lookup(s.flights, cmd.flightId, '航段');
  const hasStand = Object.hasOwn(cmd, 'stand'),
    hasTime = Object.hasOwn(cmd, 'scheduledAt');
  requireThat(hasStand || hasTime, '须提供变更事项');
  if (hasStand && cmd.stand != null) text(cmd.stand, '机位');
  if (hasTime) time(cmd.scheduledAt, '新航班时刻');
  const oldStand = f.stand,
    oldTime = f.scheduledAt;
  if ((!hasStand || cmd.stand === oldStand) && (!hasTime || ms(cmd.scheduledAt) === ms(oldTime)))
    return null;
  requireThat(
    !f.lastChangedAt || ms(at) >= ms(f.lastChangedAt),
    '较早航班通知须核实，保留当前安排'
  );
  if (hasTime && ms(cmd.scheduledAt) !== ms(oldTime) && f.lastTimeChangeAt) {
    requireThat(ms(at) > ms(f.lastTimeChangeAt), '同一有效时点的改时通知互相矛盾，须核实先后');
  }
  if (hasStand) f.stand = cmd.stand;
  if (hasTime) {
    f.scheduledAt = cmd.scheduledAt;
    if (ms(cmd.scheduledAt) !== ms(oldTime)) f.lastTimeChangeAt = at;
  }
  const delta = oldTime && hasTime ? ms(f.scheduledAt) - ms(oldTime) : 0;
  const changed = [];
  if (hasStand && oldStand !== f.stand) {
    for (const task of s.tasks) {
      if (
        task.flightId === f.id &&
        (task.stand === oldStand ||
          task.pendingSiteChange?.flightId === f.id ||
          task.siteDecisions?.at(-1)?.notice?.flightId === f.id)
      ) {
        worksites.markForReview(task, f.id, oldStand, f.stand, at);
      }
    }
  }
  for (const t of s.tasks.filter(
    (x) => x.flightId === f.id && !CLOSED.has(x.status) && x.status !== 'closing'
  )) {
    changed.push(t.id);
    if (t.status === 'planned' && hasStand && (t.stand === oldStand || !t.stand)) {
      if (t.stand !== f.stand) {
        for (const p of s.staff) if (p.movement?.taskId === t.id) p.movement.holdFrom = at;
        t.relocations = t.assignments
          .filter((a) => a.arrivedAt)
          .map((a) => ({ staffId: a.staffId, at, stand: a.actualStand || t.stand }));
        for (const a of t.assignments) {
          delete a.arrivedAt;
          delete a.actualStand;
          delete a.ackAt;
        }
      }
      t.stand = f.stand;
    }
    if (delta) {
      for (const key of t.status === 'planned'
        ? ['start', 'end', 'earliestStart', 'latestArrival', 'latestEnd']
        : ['end', 'latestEnd']) {
        if (!t[key]) continue;
        const next = ms(t[key]) + delta;
        if (
          key === 'end' &&
          t.status !== 'planned' &&
          next <= Math.max(ms(t.start), ms(t.actualStart))
        ) {
          t.needsEstimate = true;
          continue;
        }
        t[key] = iso(next);
        if (key === 'end') delete t.needsEstimate;
      }
    } else if (hasTime && !oldTime && t.templateId && !t.start) {
      const tpl = (s.templates || []).find((x) => x.id === t.templateId);
      if (tpl) {
        t.start = iso(ms(f.scheduledAt) + tpl.startOffsetMinutes * 60000);
        t.end = iso(ms(f.scheduledAt) + tpl.endOffsetMinutes * 60000);
      }
    }
  }
  f.lastChangedAt = at;
  return {
    detail:
      '航班更新 ' +
      f.id +
      '，机位 ' +
      (oldStand || '待核') +
      ' → ' +
      (f.stand || '待核') +
      '，时刻 ' +
      (oldTime || '待核') +
      ' → ' +
      (f.scheduledAt || '待核'),
    changed
  };
}
function changeAvailability(s, cmd) {
  const p = lookup(s.staff, cmd.staffId, '人员');
  if (cmd.type === 'absence') {
    time(cmd.from, '缺勤开始');
    if (cmd.to != null) span(cmd.from, cmd.to, '缺勤区间');
    const to = cmd.to || null;
    if (
      p.absences.some(
        (x) =>
          ms(x.from) === ms(cmd.from) && (x.to ? ms(x.to) : Infinity) === (to ? ms(to) : Infinity)
      )
    )
      return null;
    p.absences.push({ from: cmd.from, to, returnPending: true });
    return '登记缺勤 ' + p.id + ' ' + cmd.from + ' 至 ' + (to || '待核');
  }
  const at = time(cmd.at, '实际返岗时刻');
  let altered = false;
  p.absences = p.absences.flatMap((x) => {
    if (ms(x.from) <= at && (x.returnPending || !x.to || at < ms(x.to))) {
      altered = true;
      return ms(x.from) === at ? [] : [{ ...x, to: cmd.at, returnPending: false }];
    }
    return [x];
  });
  if (p.present !== true) {
    p.present = true;
    altered = true;
  }
  if (cmd.stand) {
    text(cmd.stand, '返岗位置');
    p.positions = p.positions || [];
    if (!p.positions.some((x) => x.at === cmd.at && x.stand === cmd.stand)) {
      p.positions.push({ at: cmd.at, stand: cmd.stand });
      altered = true;
    }
  }
  return altered ? '核实返岗 ' + p.id + '，已换派的任务保留当前分工' : null;
}
function handover(s, t, cmd, actor, at) {
  const kind = cmd.kind;
  requireThat(kind === 'execution' || kind === 'gap', '须指定交班类别');
  t.handover = t.handover || {};
  const prev = t.handover[kind];
  if (cmd.type === 'offerHandover') {
    const to = text(cmd.to, '接手标识');
    if (prev && !prev.acceptedAt && prev.to === to) return null;
    let revised = '';
    if (prev && !prev.acceptedAt) {
      text(cmd.reason, '变更拟接手人的原因');
      revised = '；撤回原拟接手人 ' + prev.to + '，原因 ' + cmd.reason;
    }
    let from = t.owner,
      role = null;
    if (kind === 'execution') {
      requireThat(ACTIVE.has(t.status), '仅执行中、暂停或待收尾的作业可移交现场执行');
      const old = t.assignments.find(
        (a) =>
          a.staffId ===
          (cmd.fromStaffId || (t.assignments.length === 1 ? t.assignments[0].staffId : null))
      );
      requireThat(old, '须明确交出的在岗人员');
      lookup(s.staff, to, '接手人员');
      requireThat(!t.assignments.some((a) => a.staffId === to), '接手人员已在本项分工中');
      from = old.staffId;
      role = old.role;
    } else requireThat(t.status === 'planned' && missing(t) > 0, '无待交接的缺额');
    requireThat(from !== to, '接手方须不同于交出方');
    const nextCheckAt = cmd.nextCheckAt || at;
    requireThat(time(nextCheckAt, '接手回查') >= ms(at), '下次回查早于交接提出');
    const fromShiftId = shifts.scopeOf(t),
      toShiftId = text(cmd.toShiftId || fromShiftId, '接收班次');
    if (prev) requireThat(ms(at) >= ms(prev.acceptedAt || prev.at), '改投早于前次交接记录');
    t.handover[kind] = {
      from,
      to,
      at,
      role,
      offeredBy: actor.id,
      fromShiftId,
      toShiftId,
      nextCheckAt
    };
    if (kind === 'execution' && prev && !prev.acceptedAt && prev.from === from) {
      t.handover[kind].coordinationSince = prev.coordinationSince || prev.at;
    }
    if (cmd.reason) t.handover[kind].reason = text(cmd.reason, '改投原因');
    if (kind === 'execution') {
      for (const [key, label] of [
        ['completedWork', '已做部分'],
        ['remainingWork', '待做部分']
      ]) {
        if (cmd[key]) t.handover[kind][key] = text(cmd[key], label);
      }
    }
    return (
      '提出' + (kind === 'gap' ? '缺额跟办' : '现场执行') + '交接 ' + from + ' → ' + to + revised
    );
  }
  requireThat(prev, '没有待接申请');
  if (kind === 'gap') permission(actor.id === prev.to);
  else permission(crewStaff(s, actor).has(prev.to));
  if (prev.acceptedAt) return null;
  requireThat(ms(at) >= ms(prev.at), '接手早于提出');
  const nextScope = prev.toShiftId || shifts.scopeOf(t);
  const archived = shifts.beforeTransfer(t, s, at, actor, nextScope, caseCore);
  if (kind === 'gap') {
    requireThat(
      t.status === 'planned' && missing(t) > 0 && t.owner === prev.from,
      '缺额已解决或跟办人已变化'
    );
    t.owner = prev.to;
    gapDesk.acceptCoordinator(t, prev, at, caseCore);
  } else {
    requireThat(ACTIVE.has(t.status), '当前进度不可交接执行');
    canRelease(t, at);
    const old = t.assignments.find((a) => a.staffId === prev.from && a.role === prev.role);
    requireThat(old && !t.assignments.some((a) => a.staffId === prev.to), '现场分工已改变');
    const start = ms(at),
      end = cmd.until ? time(cmd.until, '预计剩余结束') : ms(t.end);
    requireThat(end > start, '须提供晚于接手时刻的剩余预计结束时间');
    const p = lookup(s.staff, prev.to, '接手人员');
    const reasons = feasible(
      s,
      { ...t, stand: t.actualStand || t.stand },
      p,
      prev.role,
      context(s),
      { start, end }
    );
    requireThat(!reasons.length, '接手条件不满足：' + reasons.join('、'));
    t.worked = t.worked || [];
    t.worked.push({
      scopeShiftId: shifts.scopeOf(t),
      staffId: old.staffId,
      role: old.role,
      from: old.takeoverAt || t.actualStart,
      to: at,
      stand: t.actualStand || t.stand,
      ...(prev.completedWork ? { completedWork: prev.completedWork } : {})
    });
    t.assignments = t.assignments.filter((a) => a !== old);
    t.assignments.push({
      staffId: p.id,
      role: prev.role,
      assignedAt: at,
      takeoverAt: at,
      ackAt: at,
      arrivedAt: at
    });
    t.lastProgressAt = at;
    if (cmd.until) {
      t.end = cmd.until;
      delete t.needsEstimate;
    }
  }
  prev.acceptedAt = at;
  prev.acceptedBy = actor.id;
  shifts.completeTransfer(t, archived, nextScope, at);
  return '确认接手 ' + prev.from + ' → ' + prev.to;
}
function reconcile(s, first, at, onlyStaffId) {
  const preferred = new Set(first || []);
  const planned = s.tasks
    .filter((t) => t.status === 'planned' && t.assignments.length)
    .sort(
      (a, b) =>
        Number(preferred.has(b.id)) - Number(preferred.has(a.id)) || ms(a.start) - ms(b.start)
    );
  if (!planned.length) return [];
  const removed = [];
  let altered;
  do {
    altered = false;
    const ctx = context(s);
    for (const t of planned) {
      for (const a of [...t.assignments]) {
        if (onlyStaffId && a.staffId !== onlyStaffId) continue;
        const reasons = feasible(s, t, ctx.staff.get(a.staffId), a.role, ctx, {
          preserveBooking: true
        });
        if (!reasons.length) continue;
        t.assignments = t.assignments.filter((seat) => seat !== a);
        const person = ctx.staff.get(a.staffId);
        if (person.movement?.taskId === t.id)
          person.movement.holdFrom = person.movement.holdFrom || at;
        ctx.calendar.set(
          a.staffId,
          ctx.calendar.get(a.staffId).filter((x) => x.id !== t.id)
        );
        const event = { staffId: a.staffId, role: a.role, reasons, at };
        t.exceptions = [...(t.exceptions || []).slice(-39), event];
        removed.push({ taskId: t.id, ...event });
        altered = true;
      }
    }
  } while (altered);
  return removed;
}
function correctProgress(t, cmd, at) {
  requireThat(['actualStart', 'actualEnd'].includes(cmd.field), '更正范围限于实际起止');
  text(cmd.reason, '更正原因');
  const old = t[cmd.field];
  requireThat(old, '原实际记录不存在');
  time(cmd.value, '更正后时刻');
  if (ms(old) === ms(cmd.value)) return null;
  if (cmd.field === 'actualStart') {
    requireThat(
      t.assignments.every((a) => a.takeoverAt || !a.arrivedAt || ms(a.arrivedAt) <= ms(cmd.value)),
      '更正的开工早于人员到齐'
    );
    requireThat(
      (t.feedback || [])
        .filter((x) => ['pause', 'resume', 'finish', 'release'].includes(x.action))
        .every((x) => ms(x.at) >= ms(cmd.value)),
      '更正的开工晚于已记录的现场进度'
    );
    requireThat(
      (t.worked || []).every((x) => ms(x.to) >= ms(cmd.value)),
      '更正涉及已交接工时，须核实'
    );
    requireThat(!(t.worked || []).length, '开工更正涉及已交接的历史分段，须核实整段');
  } else {
    requireThat(
      (t.feedback || [])
        .filter((x) => ['pause', 'resume', 'start'].includes(x.action))
        .every((x) => ms(x.at) <= ms(cmd.value)),
      '实际结束早于已记录的进度'
    );
    requireThat(
      t.assignments.every((a) => !a.takeoverAt || ms(a.takeoverAt) <= ms(cmd.value)),
      '实际结束早于人员接手'
    );
  }
  t[cmd.field] = cmd.value;
  if (t.actualEnd && t.actualStart)
    requireThat(ms(t.actualEnd) >= ms(t.actualStart), '实际结束早于开工');
  if (cmd.field === 'actualEnd') {
    t.lastProgressAt = cmd.value;
    if (t.releasedAt) t.releasedAt = cmd.value;
  }
  return '更正 ' + cmd.field + ' ' + old + ' → ' + cmd.value + '，原因 ' + cmd.reason;
}
function apply(state, cmd, actor) {
  requireThat(isMap(cmd), '动作格式无效');
  permission(isMap(actor) && validText(actor.id) && KNOWN_ROLES.has(actor.role));
  permission(
    WRITE_ROLES.has(actor.role) ||
      (actor.role === 'crew' && ['progress', 'acceptHandover'].includes(cmd.type))
  );
  if (cmd.type === 'correctProgress') permission(actor.role === 'supervisor');
  const s = structuredClone(state),
    at = cmd.at || new Date().toISOString();
  time(at, '本次业务时刻');
  if (actor.role === 'crew') {
    const target = s.tasks.find((x) => x.id === cmd.taskId);
    const owned = crewStaff(s, actor),
      member = cmd.staffId || actor.staffId;
    const canLocate =
      cmd.action === 'locate' &&
      owned.has(member) &&
      s.staff.some((p) => p.id === member && p.movement?.taskId === cmd.taskId);
    permission(
      target &&
        (cmd.type === 'progress'
          ? crewCanAct(s, target, actor, cmd.staffId || null) || canLocate
          : cmd.kind === 'execution' && owned.has(target.handover?.execution?.to))
    );
  }
  const t = cmd.taskId ? lookup(s.tasks, cmd.taskId, '作业') : null;
  const taskCommands = [
    'assign',
    'unassign',
    'progress',
    'cancel',
    'offerHandover',
    'acceptHandover',
    'correctProgress',
    'confirmPrerequisite',
    'reviseTask',
    'relocateTask',
    'confirmWorkSite',
    'reviewGap',
    'setTaskShift',
    'coordinateHandover'
  ];
  if (taskCommands.includes(cmd.type)) requireThat(t, '须指定作业');
  let result;
  switch (cmd.type) {
    case 'upsertFlight':
      result = upsertFlight(s, cmd);
      break;
    case 'addTask':
      result = createTask(s, cmd.task) ? '新建作业 ' + cmd.task.id : null;
      break;
    case 'changeFlight':
      result = changeFlight(s, cmd, at);
      break;
    case 'reviseStaff':
      result = roster.revisePerson(s, cmd, at, caseCore);
      break;
    case 'cancelFlight':
      result = roster.cancelLeg(s, cmd, actor, at, caseCore, cancel);
      break;
    case 'assign':
    case 'unassign':
      result = assignment(s, t, cmd, actor, at);
      break;
    case 'progress':
      result = progress(s, t, cmd, actor, at);
      break;
    case 'cancel':
      result = cancel(s, t, cmd, at);
      break;
    case 'absence':
    case 'return':
      result = changeAvailability(s, cmd);
      break;
    case 'offerHandover':
    case 'acceptHandover':
      result = handover(s, t, cmd, actor, at);
      break;
    case 'correctProgress':
      result = correctProgress(t, cmd, at);
      break;
    case 'confirmPrerequisite': {
      const pre = (t.externalPrerequisites || []).find((p) => p.name === cmd.name);
      requireThat(pre, '未登记的外部前序');
      if (pre.confirmedAt) {
        requireThat(ms(pre.confirmedAt) === ms(at), '前序实际完成时刻不同，需核实');
        return s;
      }
      pre.confirmedAt = at;
      pre.confirmedBy = actor.id;
      result = '核实外部前序完成 ' + pre.name;
      break;
    }
    case 'reviseTask': {
      requireThat(t.status === 'planned' && isMap(cmd.changes), '仅可调整未开工作业');
      text(cmd.reason, '调整原因');
      const before = JSON.stringify(t),
        oldNeeds = t.needs;
      for (const [k, v] of Object.entries(cmd.changes)) {
        requireThat(
          [
            'start',
            'end',
            'earliestStart',
            'latestEnd',
            'latestArrival',
            'dependsOn',
            'externalPrerequisites',
            'owner',
            'needs',
            'missingLimitPolicy'
          ].includes(k),
          '不支持的作业调整项目'
        );
        if (k === 'needs') {
          validateNeeds(v);
          conditions.checkSeatReduction(t, v);
        }
        if (k === 'missingLimitPolicy') conditions.validateMissingLimitPolicy(v);
        if (k === 'externalPrerequisites')
          requireThat(
            Array.isArray(v) &&
              v.every((p) => !p.confirmedAt) &&
              !(t.externalPrerequisites || []).some((p) => p.confirmedAt),
            '已确认的外部前序须保留'
          );
        t[k] = structuredClone(v);
      }
      if (JSON.stringify(t) === before) return s;
      const seatChanges = conditions.describeSeatChanges(oldNeeds, t.needs);
      result = {
        detail:
          '调整作业 ' +
          Object.keys(cmd.changes).join('、') +
          (seatChanges ? '（' + seatChanges + '）' : '') +
          '，原因 ' +
          cmd.reason,
        changed: [t.id]
      };
      break;
    }
    case 'registerNotice':
    case 'claimNotice':
    case 'resolveNotice':
      result = notices.receive(s, cmd, actor, at, caseCore);
      break;
    case 'reviewGap':
      result = gapDesk.review(t, cmd, actor, at, caseCore);
      break;
    case 'relocateTask':
      result = worksites.relocate(s, t, cmd, actor, at, caseCore);
      break;
    case 'confirmWorkSite':
      result = worksites.stay(t, cmd, actor, at, caseCore);
      break;
    case 'coordinateHandover':
      result = handoverDesk.arrange(s, t, cmd, actor, at, caseCore);
      break;
    case 'setTaskShift':
      result = shifts.registeredScope(t, cmd, at, actor, caseCore);
      break;
    case 'closeShift':
      result = shifts.close(s, cmd, actor, at, caseCore);
      break;
    default:
      throw new Error('不支持的业务动作');
  }
  if (result == null) return s;
  if (!s.asOf || ms(at) > ms(s.asOf)) s.asOf = at;
  validateStructure(s);
  if (['correctProgress', 'relocateTask', 'acceptHandover'].includes(cmd.type))
    validateActualOccupations(context(s));
  const changed = typeof result === 'object' ? result.changed : [];
  const deskOnly =
    [
      'registerNotice',
      'claimNotice',
      'reviewGap',
      'setTaskShift',
      'confirmWorkSite',
      'coordinateHandover',
      'closeShift',
      'offerHandover'
    ].includes(cmd.type) ||
    (cmd.type === 'resolveNotice' && !changed.length);
  const removals = deskOnly
    ? []
    : reconcile(s, changed, at, cmd.type === 'reviseStaff' ? cmd.staffId : null);
  if ((cmd.type === 'relocateTask' || cmd.type === 'acceptHandover') && removals.length) {
    throw new Error('接续影响既有分工 ' + removals[0].taskId + '，请先明确协调');
  }
  if (cmd.type === 'assign' && removals.length) {
    const protectedSeat = removals[0];
    throw new Error(
      '此次派工会改变已确认分工 ' + protectedSeat.taskId + '：' + protectedSeat.reasons.join('、')
    );
  }
  gapDesk.afterChanges(state, s, at, caseCore);
  if (cmd.type === 'cancelFlight') {
    for (const taskId of changed) {
      shifts.recordAttendance(state, s, { type: 'cancel', taskId }, at);
    }
  } else {
    shifts.recordAttendance(state, s, cmd, at);
  }
  record(
    s,
    cmd,
    actor,
    at,
    typeof result === 'object' ? result.detail : result,
    result.evidence ? { evidence: result.evidence } : {}
  );
  for (const x of removals)
    record(
      s,
      { type: 'review', staffId: x.staffId, taskId: x.taskId },
      actor,
      at,
      '解除失效的' + x.role + '分工：' + x.reasons.join('、').slice(0, 1850)
    );
  return s;
}
module.exports = { validate, view, apply, emptyState };
