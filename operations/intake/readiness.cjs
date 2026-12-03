'use strict';

const domain = require('../../app/domain.cjs');

function inspectShift(state) {
  const report = {
    title: '现场班次资料预检',
    reviewedAt: new Date().toISOString(),
    structurallyValid: false,
    counts: {},
    findings: [],
    status: '无法导入'
  };
  function issue(level, category, objectId, detail, owner) {
    report.findings.push({ level, category, objectId, detail, owner });
  }
  try {
    domain.validate(state);
  } catch (error) {
    issue('错误', '整班结构', null, error.message, '资料整理岗位与实施人员');
    return report;
  }
  report.structurallyValid = true;
  report.counts = {
    flights: state.flights.length,
    staff: state.staff.length,
    tasks: state.tasks.length,
    directionPairs: state.routes.length,
    roleSeats: 0,
    missingSeats: 0
  };
  const view = domain.view(state, { id: '资料核对', role: 'supervisor' });
  const seats = new Set();
  const skills = new Set(state.staff.flatMap((p) => p.skills.map((s) => s.role)));
  const coveredFlights = new Set();
  const activeStands = new Set();
  const missingDirections = new Set();
  const explicitShifts = new Set(state.tasks.filter((t) => t.scopeShiftId).map((t) => t.id));
  for (const flight of state.flights) {
    if (flight.stand) activeStands.add(flight.stand);
    else
      issue(
        '待核',
        '航段地点',
        flight.id,
        '机位暂缺，候选到位条件需在确认机位后复核',
        '航班运行岗位'
      );
    if (!flight.scheduledAt)
      issue('待核', '航班锚点', flight.id, '航班锚点时刻暂缺', '航班运行岗位');
  }
  for (const p of state.staff) {
    if (!p.stand) issue('待核', '起始地点', p.id, '缺少人员上一确认地点或上班地点', '班组负责人');
    else activeStands.add(p.stand);
    if (p.present !== true)
      issue(
        p.present === false ? '提示' : '待核',
        '在岗',
        p.id,
        p.present === false ? '本班已核实未到岗' : '尚未核实到岗情况',
        '班组负责人'
      );
    if (p.availabilityStatus === 'unknown')
      issue('待核', '可用时段', p.id, '人员可用起止未经确认', '班组负责人');
    if (p.skillStatus === 'unknown' || (!p.skillStatus && !p.skills.length))
      issue('待核', '人员资格', p.id, '岗位资格或适用范围尚待核实', '资质管理岗位');
    else if (!p.skills.length)
      issue('提示', '人员资格', p.id, '已核实当前没有可承接的资质岗位', '资质管理岗位');
    if (p.absences.some((a) => !a.to || a.returnPending)) {
      issue('提示', '缺勤区间', p.id, '有尚待结束或待核返岗的缺勤记录', '班组负责人');
    }
  }
  for (const t of view.tasks) {
    coveredFlights.add(t.flightId);
    for (const flightId of t.linkedFlightIds || []) coveredFlights.add(flightId);
    if (t.stand) activeStands.add(t.stand);
    if (!explicitShifts.has(t.id))
      issue(
        '提示',
        '班次归属',
        t.id,
        '使用默认“本班”归属。混合批次提交前须分清所属班次',
        '值班调度'
      );
    if (!t.start || !t.end) issue('待核', '任务时段', t.id, '拟工作起止时间不全', '值班调度');
    if (!t.stand) issue('待核', '任务地点', t.id, '尚未确认实际保障地点', '值班调度');
    for (const [field, key, label] of [
      ['latestArrival', 'arrival', '最晚到位'],
      ['latestEnd', 'completion', '最晚完成']
    ]) {
      if (!t[field] && t.missingLimitPolicy?.[key] !== 'notApplicable') {
        issue(
          '待核',
          '任务时限',
          t.id,
          label + '未知。机场应提供时刻或确认该类限制不适用',
          '业务规则负责人'
        );
      }
    }
    for (const [role, n] of Object.entries(t.needs)) {
      seats.add(role);
      report.counts.roleSeats += n;
      report.counts.missingSeats += t.gaps?.[role] || 0;
      if (!skills.has(role))
        issue('待核', '岗位覆盖', t.id, '没有 ' + role + ' 的资格记录', '资质管理岗位');
      const candidates = t.candidates?.[role] || [];
      for (const candidate of candidates) {
        if (candidate.qualification?.covered !== true) continue;
        for (const leg of [candidate.travel?.inbound, candidate.travel?.outbound]) {
          if (!leg?.from || !leg.to || typeof leg.routeMinutes === 'number') continue;
          const pair = JSON.stringify([leg.from, leg.to]);
          if (missingDirections.has(pair)) continue;
          missingDirections.add(pair);
          issue(
            '待核',
            '缺少所需方向',
            t.id,
            leg.from + ' → ' + leg.to + ' 通行时间未提交，涉及本班已具资格的备选人员',
            '机坪运行岗位'
          );
        }
      }
      if (
        t.status === 'planned' &&
        (t.gaps?.[role] || 0) > 0 &&
        !candidates.some((c) => c.eligible)
      ) {
        issue(
          '提示',
          '可派人选',
          t.id,
          role + ' 目前无人可派，需核实资格、转场与既有分工',
          '当班调度'
        );
      }
    }
    if (!Object.keys(t.needs).length)
      issue('待核', '岗位名额', t.id, '岗位及人数未核实', '岗位负责人');
    for (const pre of t.externalPrerequisites || []) {
      if (!pre.confirmedAt && !pre.expectedAt)
        issue(
          '待核',
          '外部前序',
          t.id,
          pre.name + ' 的预计和实际完成时间均未提供',
          '外部岗位联系人'
        );
    }
  }
  for (const f of state.flights)
    if (!coveredFlights.has(f.id)) {
      issue(
        '提示',
        '航段作业覆盖',
        f.id,
        '该航段尚未关联试点作业，请确认是否属于当班范围',
        '值班调度'
      );
    }
  const routePoints = new Set(state.routes.flatMap((r) => [r.from, r.to]));
  for (const stand of activeStands) {
    if (!routePoints.has(stand))
      issue(
        '待核',
        '通行资料',
        stand,
        '通行表中没有该地点。核实所需方向与本地准备时间',
        '机坪运行岗位'
      );
  }
  report.counts.roleTypes = seats.size;
  report.status = report.findings.some((f) => f.level === '待核') ? '存在待核事项' : '可供业务复验';
  return report;
}

module.exports = { inspectShift };
