'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { validate, emptyState } = require('../../app/domain.cjs');
const { readText, tableRows } = require('./csv.cjs');
const { tables } = require('./tables.cjs');

function invalid(row, message) {
  throw new Error(row.file + ' 第 ' + row.line + ' 行：' + message);
}

function field(row, name, required = true) {
  const value = row.data[name];
  if (!value && required) invalid(row, '请填写“' + name + '”');
  if (value && value.length > 250) invalid(row, '“' + name + '”超过250字');
  return value || null;
}

function count(row, name, minimum) {
  const raw = field(row, name);
  if (!/^\d+$/.test(raw)) invalid(row, name + '须为整数');
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < minimum) invalid(row, name + '超出允许范围');
  return value;
}

function instant(row, name, required = false) {
  const value = field(row, name, required);
  if (!value) return null;
  const date = value.slice(0, 10);
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    !Number.isFinite(Date.parse(date + 'T00:00:00Z')) ||
    new Date(date + 'T00:00:00Z').toISOString().slice(0, 10) !== date
  ) {
    invalid(row, name + '须为有效日期、时分及所在时区，如 2026-12-02T09:55:00+08:00');
  }
  return value;
}

function option(row, name, choices) {
  const value = field(row, name);
  if (!choices.includes(value)) invalid(row, name + '须为 ' + choices.join(' / '));
  return value;
}

function optionalPart(object, name, value) {
  if (value !== null && value !== undefined && value !== '') object[name] = value;
}

function checkUnique(set, key, row, label) {
  if (set.has(key)) invalid(row, label + '重复');
  set.add(key);
}

function lookup(index, id, row, label) {
  const match = index.get(id);
  if (!match) invalid(row, label + '不存在：' + id);
  return match;
}

function addObjects(rows, convert) {
  const records = [];
  const index = new Map();
  for (const row of rows) {
    const object = convert(row);
    if (index.has(object.id)) invalid(row, '编号重复：' + object.id);
    index.set(object.id, object);
    records.push(object);
  }
  return { records, index };
}

function convertFlight(row) {
  const direction = option(row, '方向', ['进港', '离港']);
  const f = {
    id: field(row, '航段编号'),
    number: field(row, '航班号'),
    date: field(row, '运行日'),
    direction: direction === '进港' ? 'arrival' : 'departure'
  };
  optionalPart(f, 'leg', field(row, '航段区分号', false));
  optionalPart(f, 'stand', field(row, '机位', false));
  optionalPart(f, 'scheduledAt', instant(row, '计划时刻'));
  return f;
}

function convertPerson(row) {
  const available = option(row, '可用时段口径', ['已核实', '待核']) === '已核实';
  const qualified = option(row, '岗位资格口径', ['已核实', '待核']) === '已核实';
  const present = option(row, '到岗状况', ['已核实', '未到岗', '待核']);
  const p = {
    id: field(row, '人员编号'),
    name: field(row, '显示名称'),
    team: field(row, '班组'),
    availableFrom: instant(row, '可用起点', available),
    availableTo: instant(row, '可用终点', available),
    availabilityStatus: available ? 'confirmed' : 'unknown',
    skillStatus: qualified ? 'confirmed' : 'unknown',
    present: present === '待核' ? null : present === '已核实',
    skills: [],
    absences: []
  };
  optionalPart(p, 'stand', field(row, '出发地点', false));
  return p;
}

function convertTask(row) {
  const task = {
    id: field(row, '作业编号'),
    flightId: field(row, '航段编号'),
    name: field(row, '作业名称'),
    owner: field(row, '责任岗位'),
    needs: Object.create(null),
    dependsOn: [],
    assignments: [],
    status: 'planned',
    missingLimitPolicy: {}
  };
  optionalPart(task, 'stand', field(row, '地点', false));
  optionalPart(task, 'start', instant(row, '计划开始'));
  optionalPart(task, 'end', instant(row, '计划结束'));
  optionalPart(task, 'earliestStart', instant(row, '最早开始'));
  optionalPart(task, 'scopeShiftId', field(row, '所属班次', false));
  for (const [name, policy, timeName, key] of [
    ['最晚到位', '到位时限口径', 'latestArrival', 'arrival'],
    ['最晚完成', '完成时限口径', 'latestEnd', 'completion']
  ]) {
    const when = instant(row, name);
    const decision = option(row, policy, ['已知', '待核', '不适用']);
    if ((decision === '已知') !== Boolean(when)) {
      invalid(row, name + '与' + policy + '不一致；已知时填时刻，待核或不适用时留空');
    }
    if (when) task[timeName] = when;
    else task.missingLimitPolicy[key] = decision === '不适用' ? 'notApplicable' : 'unknown';
  }
  return task;
}

function readDirectory(directory) {
  const list = {};
  for (const [key, definition] of Object.entries(tables)) {
    const filename = path.join(directory, definition.file);
    if (!fs.existsSync(filename))
      throw new Error('缺少 ' + definition.file + '，若没有该类记录则保留表头');
    list[key] = tableRows(readText(filename), definition.headers, definition.file);
  }
  return list;
}

function buildState(rows) {
  const state = emptyState();
  const flights = addObjects(rows.flights, convertFlight);
  const people = addObjects(rows.staff, convertPerson);
  const tasks = addObjects(rows.tasks, (row) => {
    const task = convertTask(row);
    lookup(flights.index, task.flightId, row, '所指航段');
    return task;
  });
  state.flights = flights.records;
  state.staff = people.records;
  state.tasks = tasks.records;
  const skillKeys = new Set();
  for (const row of rows.skills) {
    const staff = lookup(people.index, field(row, '人员编号'), row, '资质所属人员');
    const skill = {
      role: field(row, '岗位'),
      from: instant(row, '资格起点', true),
      to: instant(row, '资格终点', true)
    };
    const scope = field(row, '限制航班号', false);
    if (scope) {
      skill.flightNumbers = scope.split('；').map((x) => x.trim());
      if (
        skill.flightNumbers.some((x) => !x) ||
        new Set(skill.flightNumbers).size !== skill.flightNumbers.length
      )
        invalid(row, '限制航班号中包含空项或重复项');
    }
    checkUnique(
      skillKeys,
      JSON.stringify([
        staff.id,
        skill.role,
        skill.from,
        skill.to,
        (skill.flightNumbers || []).slice().sort()
      ]),
      row,
      '资格记录'
    );
    staff.skills.push(skill);
  }
  for (const row of rows.absences) {
    const staff = lookup(people.index, field(row, '人员编号'), row, '缺勤所属人员');
    const absence = { from: instant(row, '离岗时刻', true), to: instant(row, '预计结束') };
    if (option(row, '需要确认返岗', ['是', '否']) === '是') absence.returnPending = true;
    staff.absences.push(absence);
  }
  const routeKeys = new Set();
  for (const row of rows.routes) {
    const route = {
      from: field(row, '出发地点'),
      to: field(row, '到达地点'),
      minutes: count(row, '通行分钟', 0)
    };
    checkUnique(routeKeys, JSON.stringify([route.from, route.to]), row, '方向路线');
    state.routes.push(route);
  }
  for (const row of rows.needs) {
    const task = lookup(tasks.index, field(row, '作业编号'), row, '名额所属作业');
    const role = field(row, '岗位');
    if (Object.hasOwn(task.needs, role)) invalid(row, '同一作业重复定义岗位名额');
    task.needs[role] = count(row, '最低人数', 1);
  }
  for (const row of rows.dependencies) {
    const task = lookup(tasks.index, field(row, '作业编号'), row, '后续作业');
    const previous = lookup(tasks.index, field(row, '前序作业编号'), row, '前序作业');
    if (task.id === previous.id || task.dependsOn.includes(previous.id))
      invalid(row, '前序作业自身引用或重复');
    task.dependsOn.push(previous.id);
  }
  for (const row of rows.shared) {
    const task = lookup(tasks.index, field(row, '作业编号'), row, '共用作业');
    const linked = lookup(flights.index, field(row, '共用航段编号'), row, '共用航段');
    const links = (task.linkedFlightIds ??= []);
    if (task.flightId === linked.id || links.includes(linked.id))
      invalid(row, '共用航段重复或与主航段相同');
    links.push(linked.id);
  }
  for (const row of rows.external) {
    const task = lookup(tasks.index, field(row, '作业编号'), row, '依赖外部前序的作业');
    const pre = { name: field(row, '外部前序名称'), owner: field(row, '前序责任岗位') };
    optionalPart(pre, 'expectedAt', instant(row, '预计完成'));
    optionalPart(pre, 'confirmedAt', instant(row, '实际完成'));
    (task.externalPrerequisites ??= []).push(pre);
  }
  validate(state);
  return state;
}

module.exports = { readDirectory, buildState };
