'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const seed = require('./demo.json');
const { sampleRows, tables } = require('../operations/intake/tables.cjs');
const { encodeCsv, tableRows } = require('../operations/intake/csv.cjs');
const { buildState } = require('../operations/intake/convert.cjs');
const { inspectShift } = require('../operations/intake/readiness.cjs');

function transfer(person) {
  const state = structuredClone(seed);
  Object.assign(state.staff[0], person);
  const rows = sampleRows(state);
  const source = Object.fromEntries(
    Object.entries(tables).map(([key, schema]) => [
      key,
      tableRows(encodeCsv(schema.headers, rows[key]), schema.headers, schema.file)
    ])
  );
  const submitted = buildState(source);
  const review = inspectShift(submitted);
  assert.equal(review.structurallyValid, true);
  return {
    person: submitted.staff[0],
    notices: review.findings.filter((r) => r.objectId === submitted.staff[0].id)
  };
}

test('未核实人员时段和资格经资料交换仍待核，不沿用旧资格擅自派工', () => {
  const { person, notices } = transfer({
    present: undefined,
    availabilityStatus: 'unknown',
    availableFrom: null,
    availableTo: null,
    skillStatus: 'unknown'
  });
  assert.equal(person.present, null);
  assert.equal(person.availabilityStatus, 'unknown');
  assert.equal(person.skillStatus, 'unknown');
  for (const category of ['可用时段', '人员资格', '在岗']) {
    assert.ok(
      notices.some((n) => n.category === category && n.level === '待核'),
      category
    );
  }
});
test('已确认未到岗和已确认没有岗位资格在交接表中保留，报告写明原因', () => {
  const { person, notices } = transfer({ present: false, skills: [], skillStatus: 'confirmed' });
  assert.equal(person.present, false);
  assert.equal(person.skillStatus, 'confirmed');
  assert.ok(notices.some((n) => n.category === '在岗' && n.detail.includes('未到岗')));
  assert.ok(
    notices.some(
      (n) => n.category === '人员资格' && n.level === '提示' && n.detail.includes('没有')
    )
  );
});
test('宣称时段已核实但缺少边界的资料不能进入班次', () => {
  assert.throws(() => transfer({ availabilityStatus: 'confirmed', availableTo: null }), /可用终点/);
});
