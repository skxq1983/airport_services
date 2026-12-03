'use strict';

// Headings form the local interchange contract. Column order may differ in submitted files.
const tables = {
  flights: {
    file: '01_航段.csv',
    headers: ['航段编号', '航班号', '运行日', '方向', '航段区分号', '机位', '计划时刻']
  },
  staff: {
    file: '02_当班人员.csv',
    headers: [
      '人员编号',
      '显示名称',
      '班组',
      '出发地点',
      '可用起点',
      '可用终点',
      '到岗状况',
      '可用时段口径',
      '岗位资格口径'
    ]
  },
  skills: {
    file: '03_岗位资质.csv',
    headers: ['人员编号', '岗位', '资格起点', '资格终点', '限制航班号']
  },
  absences: {
    file: '04_离岗区间.csv',
    headers: ['人员编号', '离岗时刻', '预计结束', '需要确认返岗']
  },
  routes: {
    file: '05_有向通行.csv',
    headers: ['出发地点', '到达地点', '通行分钟']
  },
  tasks: {
    file: '06_保障作业.csv',
    headers: [
      '作业编号',
      '航段编号',
      '作业名称',
      '地点',
      '计划开始',
      '计划结束',
      '最早开始',
      '最晚到位',
      '到位时限口径',
      '最晚完成',
      '完成时限口径',
      '责任岗位',
      '所属班次'
    ]
  },
  needs: {
    file: '07_岗位名额.csv',
    headers: ['作业编号', '岗位', '最低人数']
  },
  dependencies: {
    file: '08_前序作业.csv',
    headers: ['作业编号', '前序作业编号']
  },
  shared: {
    file: '09_共用航段.csv',
    headers: ['作业编号', '共用航段编号']
  },
  external: {
    file: '10_外部前序.csv',
    headers: ['作业编号', '外部前序名称', '前序责任岗位', '预计完成', '实际完成']
  }
};
const policyNames = {
  unknown: '待核',
  notApplicable: '不适用'
};

function printTimeRule(time, rules, key) {
  if (time) return '已知';
  return policyNames[rules?.[key]] || '待核';
}

function sampleRows(seed) {
  const rows = Object.fromEntries(Object.keys(tables).map((key) => [key, []]));
  for (const f of seed.flights) {
    rows.flights.push([
      f.id,
      f.number,
      f.date,
      f.direction === 'arrival' ? '进港' : '离港',
      f.leg,
      f.stand,
      f.scheduledAt
    ]);
  }
  for (const p of seed.staff) {
    rows.staff.push([
      p.id,
      p.name,
      p.team,
      p.stand,
      p.availableFrom,
      p.availableTo,
      p.present === true ? '已核实' : p.present === false ? '未到岗' : '待核',
      p.availabilityStatus === 'unknown' ? '待核' : '已核实',
      p.skillStatus === 'unknown' || (!p.skillStatus && !p.skills.length) ? '待核' : '已核实'
    ]);
    for (const s of p.skills) {
      rows.skills.push([p.id, s.role, s.from, s.to, (s.flightNumbers || []).join('；')]);
    }
    for (const a of p.absences) {
      rows.absences.push([p.id, a.from, a.to, a.returnPending ? '是' : '否']);
    }
  }
  for (const route of seed.routes) rows.routes.push([route.from, route.to, route.minutes]);
  for (const task of seed.tasks) {
    rows.tasks.push([
      task.id,
      task.flightId,
      task.name,
      task.stand,
      task.start,
      task.end,
      task.earliestStart,
      task.latestArrival,
      printTimeRule(task.latestArrival, task.missingLimitPolicy, 'arrival'),
      task.latestEnd,
      printTimeRule(task.latestEnd, task.missingLimitPolicy, 'completion'),
      task.owner,
      task.scopeShiftId
    ]);
    for (const [role, count] of Object.entries(task.needs)) rows.needs.push([task.id, role, count]);
    for (const dep of task.dependsOn) rows.dependencies.push([task.id, dep]);
    for (const id of task.linkedFlightIds || []) rows.shared.push([task.id, id]);
    for (const pre of task.externalPrerequisites || []) {
      rows.external.push([task.id, pre.name, pre.owner, pre.expectedAt, pre.confirmedAt]);
    }
  }
  return rows;
}

module.exports = { tables, sampleRows };
