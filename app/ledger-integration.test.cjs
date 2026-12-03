'use strict';

const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { boot } = require('./server.cjs');
const storage = require('./storage.cjs');
const domain = require('./domain.cjs');
const fixture = require('./demo.json');
const { headings, compare, skeleton } = require('../operations/intake/ledger.cjs');
const { tableRows, encodeCsv } = require('../operations/intake/csv.cjs');

const stamp = (hhmm) => '2026-12-02T' + hhmm + ':00+08:00';
const desk = 'ops-desk';
const assignee = 'ops-P02';
const early = '机坪交出班';
const late = '机坪接续班';
const gapCoordinator = '机坪协调席';

function createWorkspace(directory, password) {
  const db = storage.dbOpen(directory, true);
  try {
    const state = structuredClone(fixture);
    state.tasks = state.tasks.filter((task) => ['T01', 'T03'].includes(task.id));
    for (const task of state.tasks) {
      task.owner = desk;
      if (task.id === 'T01') {
        task.scopeShiftId = early;
        task.needs = { 装卸: 1 };
      } else {
        task.scopeShiftId = late;
        task.needs = { 监装: 1 };
      }
    }
    storage.transaction(db, () => {
      storage.initial(db, state, domain);
      storage.makeAccount(db, desk, 'dispatcher', '', '', password);
      storage.makeAccount(db, assignee, 'crew', '', 'P02', password);
    });
  } finally {
    db.close();
  }
}

async function session(origin, username, password) {
  const result = await fetch(origin + '/api/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password })
  });
  assert.equal(result.status, 200);
  return result.headers.get('set-cookie').split(';')[0];
}

async function exportReport(origin, token, id) {
  // The report download in the console serializes the selected frozen row
  // set from /api/state. Read the same authenticated response and serialize
  // only that single report, as the button does.
  const result = await fetch(origin + '/api/state', { headers: { cookie: token } });
  assert.equal(result.status, 200);
  const snapshot = await result.json();
  const report = snapshot.view.reports.find((item) => item.id === id);
  assert.ok(report, '找不到服务已提交的结算记录 ' + id);
  return JSON.stringify(report, null, 2) + '\n';
}

function manualSheets() {
  // These entries are counted from the exercise script. Never copy the
  // engine report rows here; an incorrect engine projection must cause an
  // observable disagreement.
  const earlyRows = [
    [
      early,
      '早班交出核验',
      stamp('10:10'),
      'T01',
      'F01',
      '尚未结束',
      2,
      1,
      0,
      desk,
      '已由' + late + '接续，核对接班回执',
      stamp('10:07')
    ]
  ];
  const lateRows = [
    [
      late,
      '续班未结核验',
      stamp('10:10'),
      'T01',
      'F01',
      '尚未结束',
      1,
      1,
      0,
      'P02',
      '确认收尾完毕和实际人员释放',
      stamp('10:32')
    ],
    [
      late,
      '续班未结核验',
      stamp('10:10'),
      'T03',
      'F02',
      '尚未结束',
      0,
      0,
      1,
      gapCoordinator,
      gapCoordinator + '复核监装缺额',
      '2026-12-02T02:24:00Z'
    ]
  ];
  const mistaken = structuredClone(lateRows);
  mistaken[0][headings.indexOf('责任人或岗位')] = desk;
  mistaken[1][headings.indexOf('下次核查时刻')] = stamp('10:25');
  const wrongAttendance = structuredClone(earlyRows);
  wrongAttendance[0][headings.indexOf('现场参与人次')] = 2;
  return {
    early: encodeCsv(headings, earlyRows),
    late: encodeCsv(headings, lateRows),
    mistaken: encodeCsv(headings, mistaken),
    wrongAttendance: encodeCsv(headings, wrongAttendance)
  };
}

function exportEvidence(output, content) {
  // Optional for designated acceptance runs. A normal developer test keeps
  // its work in the per-test directory. Evidence files use no account secrets.
  fs.mkdirSync(output, { recursive: true });
  for (const [name, value] of Object.entries(content)) {
    fs.writeFileSync(path.join(output, name), value, { flag: 'wx' });
  }
}

test('从独立服务读取两班冻结结算，按人工清点逐项核验执行与缺额跟办责任、下一动作、期限和人次', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatch-ledger-'));
  const password = randomBytes(24).toString('base64url');
  let server;
  try {
    createWorkspace(directory, password);
    server = boot({ dir: directory, host: '127.0.0.1', port: 0 });
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    const dispatcherSession = await session(origin, desk, password);
    const crewSession = await session(origin, assignee, password);
    let version = 0;

    async function send(clock, command, token = dispatcherSession) {
      const result = await fetch(origin + '/api/commands', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: token },
        body: JSON.stringify({
          id: 'ledger-business-command-' + version,
          version,
          command: { ...command, at: stamp(clock) }
        })
      });
      const response = await result.json();
      assert.equal(result.status, 200, command.type + ' ' + JSON.stringify(response));
      assert.equal(response.version, version + 1);
      version = response.version;
    }
    await send('08:52', { type: 'assign', taskId: 'T01', staffId: 'P04', role: '装卸' });
    await send('09:00', {
      type: 'assign',
      taskId: 'T01',
      staffId: 'P01',
      role: '装卸',
      replaceStaffId: 'P04',
      reason: '原派人员尚未到场，由P01实际执行'
    });
    await send('09:55', { type: 'progress', taskId: 'T01', staffId: 'P01', action: 'arrive' });
    await send('10:00', { type: 'progress', taskId: 'T01', staffId: 'P01', action: 'start' });
    await send('10:02', { type: 'cancel', taskId: 'T01', reason: '停止余项，现场留人负责清点' });
    await send('10:03', {
      type: 'offerHandover',
      taskId: 'T01',
      kind: 'execution',
      to: 'P02',
      toShiftId: late,
      nextCheckAt: stamp('10:32'),
      completedWork: '前舱已清点',
      remainingWork: '看护尾货直至实际放行'
    });
    await send('10:04', {
      type: 'reviewGap',
      taskId: 'T03',
      role: '监装',
      owner: gapCoordinator,
      note: '接班席核实后备监装员到岗',
      nextContactAt: stamp('10:24')
    });
    await send('10:07', { type: 'acceptHandover', kind: 'execution', taskId: 'T01' }, crewSession);
    await send('10:10', { type: 'closeShift', shiftId: '早班交出核验', scopeShiftId: early });
    await send('10:10', { type: 'closeShift', shiftId: '续班未结核验', scopeShiftId: late });

    const earlyJson = await exportReport(origin, dispatcherSession, '早班交出核验');
    const lateJson = await exportReport(origin, dispatcherSession, '续班未结核验');
    const earlyReport = JSON.parse(earlyJson);
    const lateReport = JSON.parse(lateJson);
    const manual = manualSheets();
    const earlyCheck = compare(earlyReport, manual.early);
    const lateCheck = compare(lateReport, manual.late);
    assert.equal(earlyCheck.matched, true, JSON.stringify(earlyCheck.differences));
    assert.equal(lateCheck.matched, true, JSON.stringify(lateCheck.differences));
    assert.equal(lateCheck.software.open, 2);
    assert.equal(lateCheck.software.gaps, 1);
    assert.equal(lateCheck.software.participantCount, 1);
    assert.equal(lateCheck.software.actualParticipantCount, 1);
    assert.equal(earlyCheck.software.participantCount, 2);
    assert.equal(earlyCheck.software.actualParticipantCount, 1);
    assert.deepEqual(earlyReport.rows[0].participantIds, ['P01', 'P04']);
    assert.equal(lateReport.summary.actualParticipantCount, 1);
    assert.deepEqual(earlyReport.rows[0].actualParticipantIds, ['P01']);
    assert.deepEqual(lateReport.rows.find((row) => row.id === 'T01').actualParticipantIds, ['P02']);
    assert.equal(lateReport.rows.find((row) => row.id === 'T03').nextOwner, gapCoordinator);
    assert.equal(lateReport.rows.find((row) => row.id === 'T03').owner, desk);

    const template = tableRows(skeleton(lateReport), headings, '核账清点表');
    assert.equal(template.length, 2);
    assert.ok(
      template.every(
        (row) => !row.data['下一动作'] && !row.data['正式参与人次'] && !row.data['现场参与人次']
      )
    );
    const attendanceMismatch = compare(earlyReport, manual.wrongAttendance);
    assert.deepEqual(attendanceMismatch.differences, [
      { taskId: 'T01', field: '现场参与人次', manual: 2, software: 1 }
    ]);
    assert.equal(attendanceMismatch.matched, false);
    assert.equal(attendanceMismatch.manual.participantCount, 2);
    assert.equal(attendanceMismatch.manual.actualParticipantCount, 2);
    const mismatch = compare(lateReport, manual.mistaken);
    assert.deepEqual(
      mismatch.differences.map((row) => [row.taskId, row.field]),
      [
        ['T01', '责任人或岗位'],
        ['T03', '下次核查时刻']
      ]
    );
    await send(
      '10:18',
      { type: 'progress', taskId: 'T01', staffId: 'P02', action: 'release' },
      crewSession
    );
    assert.equal(await exportReport(origin, dispatcherSession, '早班交出核验'), earlyJson);
    assert.equal(await exportReport(origin, dispatcherSession, '续班未结核验'), lateJson);

    if (process.env.DISPATCH_LEDGER_TEST_OUTPUT) {
      exportEvidence(path.resolve(process.env.DISPATCH_LEDGER_TEST_OUTPUT), {
        '交出班-服务导出.json': earlyJson,
        '接续班-服务导出.json': lateJson,
        '交出班-人工清点.csv': manual.early,
        '接续班-人工清点.csv': manual.late,
        '错填责任人及期限-人工清点.csv': manual.mistaken,
        '单独错填现场人次-人工清点.csv': manual.wrongAttendance,
        '清点比对结果.json':
          JSON.stringify({ earlyCheck, lateCheck, mismatch, attendanceMismatch }, null, 2) + '\n'
      });
    }
  } finally {
    if (server?.listening) {
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeIdleConnections();
      });
    }
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
