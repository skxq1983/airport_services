'use strict';

const { isDeepStrictEqual } = require('node:util');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const domain = require('../../app/domain.cjs');
const store = require('../../app/storage.cjs');
const { category } = require('./ledger.cjs');

const labels = {
  number: '航班号',
  date: '运行日',
  direction: '进出港方向',
  leg: '航段区分号',
  scheduledAt: '航班有效时刻',
  lastChangedAt: '最近确认时刻',
  lastTimeChangeAt: '改时确认时刻',
  cancellation: '航段撤销决定',
  flightId: '所属航段',
  linkedFlightIds: '共用航段',
  name: '名称',
  stand: '地点',
  start: '拟开工',
  end: '预计完工',
  owner: '责任人',
  earliestStart: '最早开工',
  latestArrival: '最晚到位',
  latestEnd: '最晚完成',
  missingLimitPolicy: '空白时限口径',
  needs: '岗位名额',
  status: '作业状态',
  assignments: '有效分工与确认',
  scopeShiftId: '责任班次',
  dependsOn: '前序作业',
  externalPrerequisites: '外部前序',
  gapReviews: '缺额回查',
  team: '班组',
  skills: '岗位及专项资格',
  skillStatus: '资格核实状态',
  present: '到岗核实',
  availabilityStatus: '可用时段核实状态',
  availableFrom: '可用起点',
  availableTo: '可用终点',
  positions: '人员位置反馈',
  movement: '在途状态',
  absences: '离岗区间',
  minutes: '通行分钟',
  actualStart: '实际开工',
  actualEnd: '实际结束',
  actualStand: '实际地点',
  worked: '历史实作分段',
  siteMoves: '现场迁位分段',
  feedback: '现场反馈',
  siteDecisions: '现场保留原位决定',
  handoverCoordination: '临时协调登记',
  confirmedPrerequisites: '外部前序实际完成依据',
  cancelledAt: '撤销时刻',
  releasedAt: '释放时刻',
  lastProgressAt: '最后进度时刻',
  handover: '交接责任',
  shiftArchive: '跨班移交记录',
  exceptions: '分工复核记录',
  scopePeople: '参与人次依据',
  history: '业务历史',
  reports: '冻结结算',
  asOf: '资料观察时刻',
  templates: '作业模板',
  notices: '待认领通知',
  needsEstimate: '剩余工时待核',
  conditionsRevisedAt: '人员条件确认时刻'
};

const planning = 'planned';
const stateLabels = {
  planned: '待开工',
  running: '执行中',
  paused: '暂停',
  closing: '收尾中',
  done: '已完成',
  cancelled: '已取消'
};
const decisions = { eligible: '可派', pending: '待核', ineligible: '不可派' };
const statusOf = (status) => stateLabels[status] || status;
const idOf = (record) => record.id;
const routeOf = (route) => JSON.stringify([route.from, route.to]);
const seatOf = (taskId, role, staffId) => JSON.stringify([taskId, role, staffId]);
const by = (values, identify = idOf) =>
  new Map((values || []).map((item) => [identify(item), item]));
const stableOrder = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const keysOf = (before, after) =>
  [...new Set([...before.keys(), ...after.keys()])].sort(stableOrder);
const valueOf = (object, key) => (Object.hasOwn(object, key) ? object[key] : null);

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort(stableOrder)
      .map((key) => [key, canonical(value[key])])
  );
}

// These arrays are memberships. Position in the input list is not a business change.
function comparable(value, field) {
  if (!Array.isArray(value)) return value;
  if (!['skills', 'assignments', 'dependsOn', 'linkedFlightIds', 'flightNumbers'].includes(field)) {
    return value;
  }
  return value
    .map((item) => {
      if (field === 'skills' && item.flightNumbers) {
        item = { ...item, flightNumbers: [...item.flightNumbers].sort(stableOrder) };
      }
      return JSON.stringify(canonical(item));
    })
    .sort(stableOrder);
}

function fieldChanges(previous, proposed) {
  const fields = [...new Set([...Object.keys(previous), ...Object.keys(proposed)])].sort(
    stableOrder
  );
  return fields
    .filter(
      (field) =>
        !isDeepStrictEqual(comparable(previous[field], field), comparable(proposed[field], field))
    )
    .map((field) => ({
      项目: labels[field] || field,
      字段: field,
      原资料: valueOf(previous, field),
      拟提交: valueOf(proposed, field)
    }));
}

function recordsDiff(before, after, identify, describe) {
  const old = by(before, identify);
  const fresh = by(after, identify);
  const rows = [];
  for (const key of keysOf(old, fresh)) {
    const a = old.get(key),
      b = fresh.get(key);
    if (!a || !b) {
      rows.push({ 标识: describe(b || a), 变化: b ? '新增' : '移除', 资料: b || a });
      continue;
    }
    const fields = fieldChanges(a, b);
    if (fields.length) rows.push({ 标识: describe(b), 变化: '修订', 明细: fields });
  }
  return rows;
}

function importCheck(state, recorded) {
  try {
    domain.validate(state, { recorded });
    return { 可以分析: true, 通过: true, 原因: '' };
  } catch (error) {
    const message = error.message;
    // A failure at the committed-seat stage follows successful validation
    // of structure, calendar references, and actual occupancy. The domain
    // projection can still explain *all* affected seats to the dispatcher.
    return { 可以分析: message.startsWith('导入派工不可执行 '), 通过: false, 原因: message };
  }
}

function baseSnapshot(file) {
  const original = fs.statSync(file, { bigint: true });
  const inspected = store.inspect(file, domain);
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const selected = store.snapshot(db, inspected.version);
    const current = fs.statSync(file, { bigint: true });
    if (
      original.dev !== current.dev ||
      original.ino !== current.ino ||
      original.size !== current.size ||
      original.mtimeNs !== current.mtimeNs
    ) {
      throw new Error('备份在验证期间发生变化，请使用独立且静止的已留存备份');
    }
    return { version: selected.version, state: selected.state };
  } finally {
    db.close();
  }
}

function seatIndex(state) {
  const seats = new Map();
  for (const task of state.tasks) {
    for (const seat of task.assignments) {
      const key = seatOf(task.id, seat.role, seat.staffId);
      seats.set(key, { key, taskId: task.id, role: seat.role, staffId: seat.staffId, seat, task });
    }
  }
  return seats;
}

function requestedByTask(seats) {
  const needed = new Map();
  for (const row of seats) {
    if (!needed.has(row.taskId)) needed.set(row.taskId, new Set());
    needed.get(row.taskId).add(row.key);
  }
  return needed;
}

function assessment(state, needed) {
  const selected = new Map();
  if (!needed.size) return selected;
  const view = domain.view(state, { id: '资料核对', role: 'supervisor' });
  for (const task of view.tasks) {
    const wanted = needed.get(task.id);
    if (!wanted || task.status !== planning) continue;
    for (const [role, candidates] of Object.entries(task.candidates)) {
      for (const person of candidates) {
        const key = seatOf(task.id, role, person.staffId);
        if (wanted.has(key)) {
          selected.set(key, {
            结论: decisions[person.decision],
            原因: person.reasons,
            来程余量分钟: person.travel?.inbound?.slackMinutes ?? null,
            去程余量分钟: person.travel?.outbound?.slackMinutes ?? null,
            资格覆盖全段: person.qualification?.covered ?? null
          });
        }
      }
    }
  }
  return selected;
}

function withPreviousAppointments(candidate, oldSeats) {
  const reference = structuredClone(candidate);
  const tasks = by(reference.tasks);
  const people = by(reference.staff);
  let restored = 0;
  for (const old of oldSeats.values()) {
    const task = tasks.get(old.taskId);
    if (
      old.task.status !== planning ||
      task?.status !== planning ||
      !people.has(old.staffId) ||
      !Object.hasOwn(task.needs, old.role)
    )
      continue;
    if (!task.assignments.some((seat) => seat.staffId === old.staffId)) {
      // For this comparison only, put the missing appointment back on the
      // person's calendar. An empty sheet must not manufacture free time.
      task.assignments.push(structuredClone(old.seat));
      restored++;
    }
  }
  return restored ? reference : null;
}

function compareSeats(before, after) {
  const prior = seatIndex(before),
    future = seatIndex(after);
  const keys = keysOf(prior, future);
  const tracked = keys.map((key) => prior.get(key) || future.get(key));
  const requested = requestedByTask(tracked);
  const oldReview = assessment(before, requested);
  const nextReview = assessment(after, requested);
  const alternate = withPreviousAppointments(after, prior);
  const heldReview = alternate ? assessment(alternate, requested) : nextReview;
  const taskMap = by(after.tasks);
  const staffMap = by(after.staff);
  const results = [];
  for (const key of keys) {
    const old = prior.get(key),
      fresh = future.get(key),
      row = old || fresh;
    const target = taskMap.get(row.taskId);
    const reasons = [];
    const wanted = target && Object.hasOwn(target.needs, row.role) ? target.needs[row.role] : 0;
    const committed = target?.assignments.filter((seat) => seat.role === row.role).length || 0;
    if (old && !fresh) reasons.push('旧分工未列入新资料，须核实撤回、接续或资料遗漏');
    if (old && !fresh && target?.status === planning && wanted > 0 && committed >= wanted) {
      reasons.push('拟提交的该岗位名额已由其他人员占满，恢复原人须另行确认换派');
    }
    if (fresh && !old) reasons.push('拟新增人员分工，核对负责人实际确认及生效时刻');
    if (!target) reasons.push('拟导入资料中找不到原作业');
    if (!staffMap.has(row.staffId)) reasons.push('拟导入资料中找不到该人员');
    if (target && !Object.hasOwn(target.needs, row.role)) reasons.push('拟导入资料中已取消原岗位');
    if (old && fresh && !isDeepStrictEqual(old.seat, fresh.seat))
      reasons.push('人员确认或现场到位记录变化');
    if (old && target && target.status !== old.task.status)
      reasons.push('作业阶段由' + statusOf(old.task.status) + '变为' + statusOf(target.status));
    const priorDecision = oldReview.get(key),
      newDecision = nextReview.get(key),
      held = heldReview.get(key);
    if (fresh && newDecision && newDecision.结论 !== '可派') {
      reasons.push('拟保留或新增的席位未通过新资料下的正式派工条件');
    }
    if (old && held && held.结论 !== '可派') {
      reasons.push('同时考虑需保留的原分工后，原安排' + held.结论);
    }
    if (
      old &&
      fresh &&
      priorDecision &&
      newDecision &&
      !isDeepStrictEqual(priorDecision, newDecision)
    ) {
      reasons.push('新资料改变了这名人员的派工或转场依据');
    }
    if (!reasons.length) continue;
    results.push({
      作业: row.taskId,
      岗位: row.role,
      人员: row.staffId,
      需确认: reasons,
      拟岗位人数: wanted,
      拟岗位已列人数: committed,
      原确认: old?.seat || null,
      拟确认: fresh?.seat || null,
      原资料判断: priorDecision || null,
      仅按拟提交名册: newDecision || null,
      保留原占用再核: held || null
    });
  }
  return results;
}

function facts(task) {
  const result = {};
  for (const key of [
    'status',
    'actualStart',
    'actualEnd',
    'actualStand',
    'lastProgressAt',
    'cancelledAt',
    'releasedAt',
    'feedback',
    'worked',
    'siteMoves',
    'siteDecisions',
    'handover',
    'shiftArchive',
    'scopePeople',
    'observedStart',
    'handoverCoordination'
  ]) {
    const field = task[key];
    if (field === undefined || field === null) continue;
    if (key === 'status' && field === planning) continue;
    if (typeof field === 'object' && !Object.keys(field).length) continue;
    result[key] = field;
  }
  const actualSeats = [];
  for (const seat of task.assignments) {
    const observation = {};
    for (const key of ['ackAt', 'arrivedAt', 'actualStand', 'takeoverAt']) {
      if (seat[key]) observation[key] = seat[key];
    }
    if (Object.keys(observation).length || task.actualStart) {
      actualSeats.push({ role: seat.role, staffId: seat.staffId, ...observation });
    }
  }
  if (actualSeats.length) result.assignments = actualSeats;
  const prerequisites = (task.externalPrerequisites || []).filter((entry) => entry.confirmedAt);
  if (prerequisites.length) result.confirmedPrerequisites = prerequisites;
  return result;
}

function factChanges(before, after) {
  const old = by(before.tasks),
    next = by(after.tasks);
  const risks = [];
  for (const key of keysOf(old, next)) {
    const a = old.get(key),
      b = next.get(key);
    const prior = a ? facts(a) : {},
      fresh = b ? facts(b) : {};
    const changes = fieldChanges(prior, fresh);
    if (!changes.length) continue;
    const instruction = Object.keys(prior).length
      ? '须逐项核对既有现场或责任记录。班组核实实际发生时刻、地点与参与人后，再决定如何保全或更正。'
      : '拟新增现场或责任事实，由实际班组核对报告人、发生时刻和现场依据。';
    risks.push({
      作业: key,
      原阶段: a ? statusOf(a.status) : null,
      拟列阶段: b ? statusOf(b.status) : null,
      处置: instruction,
      明细: changes
    });
  }
  return risks;
}

function frozenLabel(row) {
  try {
    return category(row.status);
  } catch {
    return '原快照使用其他去向，须按原口径核实';
  }
}

function reportsChanged(before, after) {
  const prior = by(before.reports),
    next = by(after.reports);
  const findings = [];
  for (const id of keysOf(prior, next)) {
    const a = prior.get(id),
      b = next.get(id);
    if (isDeepStrictEqual(a, b)) continue;
    const outer = (value) =>
      Object.fromEntries(Object.entries(value || {}).filter(([key]) => key !== 'rows'));
    const oldRows = by(a?.rows),
      freshRows = by(b?.rows);
    const rows = [];
    for (const rowId of keysOf(oldRows, freshRows)) {
      const x = oldRows.get(rowId),
        y = freshRows.get(rowId);
      if (isDeepStrictEqual(x, y)) continue;
      rows.push({
        作业: rowId,
        原去向: x ? frozenLabel(x) : null,
        拟列去向: y ? frozenLabel(y) : null,
        原数据: x || null,
        拟列数据: y || null
      });
    }
    findings.push({
      结算: id,
      班次: (b || a).scopeShiftId || '原记录未指定',
      截止: (b || a).asOf,
      风险: !b
        ? '原冻结账将从拟导入的当前资料中消失'
        : !a
          ? '拟新增冻结结算，须查验签认依据'
          : '原冻结报告内容或明细顺序发生变化',
      报告差异: fieldChanges(outer(a), outer(b)),
      逐项去向差异: rows
    });
  }
  return findings;
}

function historyChange(before, after) {
  const prior = before.history;
  const fresh = after.history;
  let matching = 0;
  while (
    matching < prior.length &&
    matching < fresh.length &&
    isDeepStrictEqual(prior[matching], fresh[matching])
  )
    matching++;
  if (matching === prior.length && matching === fresh.length) return null;
  return {
    原记录数: prior.length,
    拟提交记录数: fresh.length,
    相同前缀条数: matching,
    提示:
      matching === prior.length
        ? '拟增加操作历史，须核实实际操作者和来源'
        : '旧业务历史被删减、改写或调序，须留存归档并核实首个差异',
    首个差异序号: matching + 1,
    旧记录: prior[matching] || null,
    拟列记录: fresh[matching] || null
  };
}

function demands(changes, effects, actual, reports) {
  const tasks = new Map(),
    staff = new Map();
  function add(target, id, reason) {
    if (!target.has(id)) target.set(id, new Set());
    target.get(id).add(reason);
  }
  for (const task of changes.保障作业) add(tasks, task.标识, '作业资料' + task.变化);
  for (const person of changes.人员及岗位资格) add(staff, person.标识, '人员资料' + person.变化);
  for (const item of effects) {
    for (const reason of item.需确认) {
      add(tasks, item.作业, item.岗位 + ' / ' + item.人员 + '：' + reason);
      add(staff, item.人员, item.作业 + ' / ' + item.岗位 + '：' + reason);
    }
  }
  for (const risk of actual) add(tasks, risk.作业, '现场事实或交接记录有变化');
  for (const report of reports) {
    for (const row of report.逐项去向差异)
      add(tasks, row.作业, '冻结账 ' + report.结算 + ' 发生变化');
  }
  const list = (map) =>
    [...map.entries()]
      .sort(([a], [b]) => stableOrder(a, b))
      .map(([标识, reasons]) => ({ 标识, 事项: [...reasons] }));
  return { 作业: list(tasks), 人员: list(staff) };
}

function reviewChange(before, after) {
  const previous = importCheck(before, true),
    proposed = importCheck(after, false);
  const result = {
    用途: '拟导入整班资料的只读对照',
    范围: '仅比较这两个输入文件。运行中的最新版本、机场规则和实际指令仍须由当班岗位重新核对。',
    原资料校验: previous,
    拟导入校验: proposed,
    观察时刻: { 原资料: before?.asOf ?? null, 拟提交: after?.asOf ?? null }
  };
  if (!previous.可以分析 || !proposed.可以分析) {
    return { ...result, 判定: '输入结构、引用或实际占用有误，无法可靠展开分工对照', 退出码: 1 };
  }
  const records = {
    航段: recordsDiff(before.flights, after.flights, idOf, idOf),
    保障作业: recordsDiff(before.tasks, after.tasks, idOf, idOf),
    人员及岗位资格: recordsDiff(before.staff, after.staff, idOf, idOf),
    方向通行: recordsDiff(
      before.routes,
      after.routes,
      routeOf,
      (route) => route.from + ' → ' + route.to
    ),
    作业模板: recordsDiff(before.templates, after.templates, idOf, idOf),
    通知: recordsDiff(before.notices, after.notices, idOf, idOf)
  };
  const groupKeys = new Set([
    'flights',
    'tasks',
    'staff',
    'routes',
    'templates',
    'notices',
    'reports',
    'history'
  ]);
  const remainder = (state) =>
    Object.fromEntries(Object.entries(state).filter(([key]) => !groupKeys.has(key)));
  const other = fieldChanges(remainder(before), remainder(after));
  const effects = compareSeats(before, after);
  const actual = factChanges(before, after);
  const reports = reportsChanged(before, after);
  const audit = historyChange(before, after);
  const allChanges = Object.values(records).reduce((sum, rows) => sum + rows.length, 0);
  const needsReview = Boolean(
    allChanges || other.length || effects.length || actual.length || reports.length || audit
  );
  let code = needsReview ? 2 : 0;
  if (!previous.通过 || !proposed.通过) code = 1;
  return {
    ...result,
    退出码: code,
    判定: [
      '本次对照未发现资料差异或既有席位异常',
      '至少一份资料未通过对应业务校验，须核实后重新预演',
      '已列出差异或风险，须人工核对、留存处置依据'
    ][code],
    汇总: {
      资料变化条目: allChanges + other.length,
      待核分工: effects.length,
      涉及现场事实作业: actual.length,
      涉及冻结报告: reports.length,
      业务历史变化: Boolean(audit)
    },
    待人工核对: demands(records, effects, actual, reports),
    资料逐项差异: records,
    其他班次属性: other,
    分工预演依据:
      '待办人选使用当前业务规则判断资格、时段与前后作业。另在内存中保留原有名席位重算相邻占用，提示遗漏分工造成的虚假空闲。名额是否还有余量须同时核对拟岗位人数和已列人数；现场已开工的作业单独核对实绩。',
    已确认分工对照: effects,
    现场事实和交接风险: actual,
    冻结账风险: reports,
    业务历史差异: audit,
    值班长核对: [
      '确认原文件来自拟接替版本，核对两份文件的运行日、班次、范围和提取时刻。',
      '逐项确认移除、改派、岗位和通行变更，联系所列人员及现场责任岗位。',
      '核对实际起止、收尾、交接、原冻结报告和操作历史，保留备份及必要的更正依据。',
      '提交前检查当前班次版本是否变化。后续变更发生时，取得最新基线后重新对照。'
    ]
  };
}

module.exports = { baseSnapshot, reviewChange };
