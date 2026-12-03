'use strict';

const { tableRows, encodeCsv } = require('./csv.cjs');

const headings = [
  '班次',
  '结算标识',
  '截止时刻',
  '作业编号',
  '航段编号',
  '归类',
  '正式参与人次',
  '现场参与人次',
  '未补名额',
  '责任人或岗位',
  '下一动作',
  '下次核查时刻'
];
const classes = new Set(['已完工', '已取消', '尚未结束']);
function category(status) {
  if (status === 'done') return '已完工';
  if (status === 'cancelled') return '已取消';
  if (['planned', 'running', 'paused', 'closing'].includes(status)) return '尚未结束';
  throw new Error('结算含无法识别的作业状态：' + String(status));
}
function totalGaps(gaps) {
  if (!gaps || typeof gaps !== 'object' || Array.isArray(gaps))
    throw new Error('缺少分岗位名额记录');
  let total = 0;
  for (const n of Object.values(gaps)) {
    if (!Number.isSafeInteger(n) || n < 0) throw new Error('结算的缺口数不是非负整数');
    total += n;
  }
  return total;
}
function comparableTime(time) {
  if (!time) return '';
  if (
    typeof time !== 'string' ||
    !/(Z|[+-]\d\d:\d\d)$/.test(time) ||
    !Number.isFinite(Date.parse(time))
  ) {
    throw new Error('时刻须包含运行日期及具体时区');
  }
  return new Date(time).toISOString();
}
function checkReport(report) {
  if (
    !report ||
    typeof report.id !== 'string' ||
    !report.id ||
    !report.asOf ||
    !Array.isArray(report.rows)
  ) {
    throw new Error('请使用从班次结算详情导出的单次结算 JSON');
  }
  comparableTime(report.asOf);
  const items = new Map();
  for (const r of report.rows) {
    if (typeof r.id !== 'string' || !r.id || items.has(r.id))
      throw new Error('报告的作业编号缺少或重复');
    if (!Number.isSafeInteger(r.participantCount) || r.participantCount < 0) {
      throw new Error('这份报告没有 v1.1 的逐项参与人次；旧快照须按原口径复核');
    }
    if (!Number.isSafeInteger(r.actualParticipantCount) || r.actualParticipantCount < 0) {
      throw new Error('报告缺少有效的现场参与人次，旧快照须按原口径复核');
    }
    if (r.actualParticipantCount > r.participantCount) {
      throw new Error('报告现场参与人次超过正式参与人次，作业 ' + r.id);
    }
    items.set(r.id, {
      id: r.id,
      flightId: r.flightId,
      category: category(r.status),
      participants: r.participantCount,
      actualParticipants: r.actualParticipantCount,
      gaps: totalGaps(r.gaps),
      owner: r.nextOwner || r.owner || '',
      action: r.nextAction || '',
      due: comparableTime(r.nextDueAt)
    });
  }
  return items;
}
function skeleton(report) {
  const items = checkReport(report);
  if (!items.size) throw new Error('报告没有作业，请按空班交接记录复验');
  const rows = [...items.values()].map((r) => [
    report.scopeShiftId || '',
    report.id,
    report.asOf,
    r.id,
    r.flightId,
    ...Array(headings.length - 5).fill('')
  ]);
  return encodeCsv(headings, rows);
}

function readManual(text, report) {
  let rows;
  try {
    rows = tableRows(text, headings, '人工清点表');
  } catch (error) {
    // A saved eleven-column manual sheet already contains a formal count.
    // Retain its other independently entered figures. The missing attendance
    // count must remain distinguishable from an observed zero in the result.
    if (!error.message.includes('多余列：参与人次')) throw error;
    const legacyHeadings = headings
      .filter((heading) => heading !== '现场参与人次')
      .map((heading) => (heading === '正式参与人次' ? '参与人次' : heading));
    rows = tableRows(text, legacyHeadings, '原版人工清点表');
    for (const row of rows) row.data['正式参与人次'] = row.data['参与人次'];
  }
  if (!rows.length && report.rows.length) throw new Error('人工清点表没有作业记录');
  const items = new Map();
  for (const { line, data: d } of rows) {
    const fail = (message) => {
      throw new Error('人工清点表第 ' + line + ' 行：' + message);
    };
    if (d['班次'] !== (report.scopeShiftId || '')) fail('所属班次与报告不同');
    if (d['结算标识'] !== report.id) fail('结算标识与选定报告不同');
    if (comparableTime(d['截止时刻']) !== comparableTime(report.asOf))
      fail('截止时刻与选定报告不同');
    if (!d['作业编号'] || items.has(d['作业编号'])) fail('缺少或重复作业编号');
    if (!d['航段编号']) fail('须填写航段编号');
    if (!classes.has(d['归类'])) fail('归类须为已完工、已取消或尚未结束');
    const numbers = {};
    for (const [from, to] of [
      ['正式参与人次', 'participants'],
      ['现场参与人次', 'actualParticipants'],
      ['未补名额', 'gaps']
    ]) {
      if (from === '现场参与人次' && d[from] === undefined) {
        numbers[to] = null;
        continue;
      }
      if (!/^\d+$/.test(d[from]) || !Number.isSafeInteger(Number(d[from])))
        fail(from + '须填写非负整数');
      numbers[to] = Number(d[from]);
    }
    items.set(d['作业编号'], {
      id: d['作业编号'],
      flightId: d['航段编号'],
      category: d['归类'],
      ...numbers,
      owner: d['责任人或岗位'],
      action: d['下一动作'],
      due: comparableTime(d['下次核查时刻'])
    });
  }
  return items;
}
const labels = {
  flightId: '航段编号',
  category: '归类',
  participants: '正式参与人次',
  actualParticipants: '现场参与人次',
  gaps: '未补名额',
  owner: '责任人或岗位',
  action: '下一动作',
  due: '下次核查时刻'
};
function totals(items) {
  const sum = {
    tasks: items.size,
    done: 0,
    cancelled: 0,
    open: 0,
    participantCount: 0,
    actualParticipantCount: 0,
    gaps: 0
  };
  for (const row of items.values()) {
    const k = { 已完工: 'done', 已取消: 'cancelled', 尚未结束: 'open' }[row.category];
    sum[k] += 1;
    sum.participantCount += row.participants;
    if (row.actualParticipants === null) sum.actualParticipantCount = null;
    else if (sum.actualParticipantCount !== null)
      sum.actualParticipantCount += row.actualParticipants;
    sum.gaps += row.gaps;
  }
  return sum;
}
function compare(report, manual) {
  const actual = checkReport(report);
  const expected = readManual(manual, report);
  const differences = [];
  for (const id of new Set([...actual.keys(), ...expected.keys()])) {
    const a = actual.get(id),
      e = expected.get(id);
    if (!a || !e) {
      differences.push({
        taskId: id,
        field: '清单归属',
        manual: e ? '有' : '无',
        software: a ? '有' : '无'
      });
      continue;
    }
    for (const [key, label] of Object.entries(labels)) {
      if (a[key] !== e[key])
        differences.push({ taskId: id, field: label, manual: e[key], software: a[key] });
    }
  }
  const calculated = totals(actual);
  const summary = report.summary || {};
  for (const [key, k] of [
    ['tasks', 'total'],
    ['done', 'done'],
    ['cancelled', 'cancelled'],
    ['open', 'open'],
    ['gaps', 'gaps'],
    ['participantCount', 'participantCount'],
    ['actualParticipantCount', 'actualParticipantCount']
  ]) {
    if (calculated[key] !== summary[k]) {
      differences.push({
        taskId: null,
        field: '报告汇总 ' + k,
        software: summary[k] ?? null,
        rows: calculated[key]
      });
    }
  }
  return {
    reportId: report.id,
    scopeShiftId: report.scopeShiftId || null,
    asOf: report.asOf,
    matched: differences.length === 0,
    software: calculated,
    manual: totals(expected),
    differences
  };
}
module.exports = { headings, category, checkReport, skeleton, compare };
