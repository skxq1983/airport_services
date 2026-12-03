'use strict';

const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { boot } = require('../app/server.cjs');
const store = require('../app/storage.cjs');
const domain = require('../app/domain.cjs');
const { headings } = require('./intake/ledger.cjs');
const { tableRows } = require('./intake/csv.cjs');

const root = path.resolve(__dirname, '..');
const reportsDirectory = path.join(root, 'evidence', '两班台账核对');
const demoFile = path.join(root, 'app', 'demo.json');
const samples = [
  { label: '交出班', official: 2, actual: 1, tasks: 1, gaps: 0 },
  { label: '接续班', official: 1, actual: 1, tasks: 2, gaps: 1 }
];
const roles = ['supervisor', 'dispatcher', 'crew', 'viewer'];
function file(name) {
  return path.join(reportsDirectory, name);
}
function readJson(filename) {
  return JSON.parse(fs.readFileSync(filename, 'utf8'));
}
function prepare(directory, credentials) {
  const seed = readJson(demoFile);
  seed.reports = samples.map((sample) => readJson(file(sample.label + '-服务导出.json')));
  const db = store.dbOpen(directory, true);
  try {
    store.transaction(db, () => {
      store.initial(db, seed, domain);
      for (const role of roles) {
        const secret = randomBytes(24).toString('base64url');
        const id = 'review-' + role;
        credentials.set(role, { username: id, password: secret });
        store.makeAccount(db, id, role, '', role === 'crew' ? 'P01' : '', secret);
      }
    });
  } finally {
    db.close();
  }
}
async function saveDownload(page, id) {
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator(id).click()]);
  assert.equal(await download.failure(), null);
  const filename = await download.path();
  return { name: download.suggestedFilename(), text: fs.readFileSync(filename, 'utf8') };
}
async function submit(page, id, action) {
  const [response] = await Promise.all([
    page.waitForResponse(
      (r) =>
        r.url().endsWith('/api/review') &&
        r.request().method() === 'POST' &&
        r.request().postDataJSON().action === action
    ),
    page.locator(id).click()
  ]);
  const data = await response.json();
  assert.equal(response.status(), 200, JSON.stringify(data));
  assert.equal(data.action, action);
  return data;
}
async function loginThroughForm(page, origin, credential) {
  await page.goto(origin);
  await page.getByLabel('账号', { exact: true }).fill(credential.username);
  await page.getByLabel('口令').fill(credential.password);
  await page.getByRole('button', { name: '进入工作台', exact: true }).click();
  await page.getByRole('heading', { name: '班次作业台' }).waitFor();
}
async function frame(context, origin) {
  const response = await context.request.get(origin + '/api/state');
  assert.equal(response.status(), 200);
  return response.json();
}
async function verifyPermissions(browser, origin, credentials) {
  const results = [];
  for (const role of ['anonymous', 'dispatcher', 'crew', 'viewer']) {
    const context = await browser.newContext({ locale: 'zh-CN' });
    try {
      const page = await context.newPage();
      if (role !== 'anonymous') {
        await loginThroughForm(page, origin, credentials.get(role));
        assert.equal(await page.locator('a[href="/review.html"]').count(), 0);
      }
      const [opened] = await Promise.all([
        page.waitForResponse(
          (r) => r.url().endsWith('/api/review') && r.request().method() === 'GET'
        ),
        page.goto(origin + '/review.html')
      ]);
      const expected = role === 'anonymous' ? 401 : 403;
      assert.equal(opened.status(), expected);
      await page.waitForFunction(() => document.querySelector('#tools').hidden);
      const gates = {};
      for (const action of ['readiness', 'template', 'compare']) {
        const denied = await context.request.post(origin + '/api/review', { data: { action } });
        assert.equal(denied.status(), expected);
        gates[action] = denied.status();
      }
      results.push({ role, pageData: opened.status(), operations: gates });
    } finally {
      await context.close();
    }
  }
  return results;
}

async function run() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'airport-review-browser-'));
  const credentials = new Map();
  const checks = [];
  const errors = [];
  const rejectedWrites = [];
  let server;
  let browser;
  function record(id, name, observed) {
    checks.push({ id, name, result: 'PASS', observed });
  }
  try {
    prepare(directory, credentials);
    server = boot({ dir: directory, host: '127.0.0.1', port: 0 });
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.BROWSER_EXECUTABLE || undefined,
      args: ['--disable-gpu', '--no-first-run']
    });
    const context = await browser.newContext({
      acceptDownloads: true,
      viewport: { width: 1280, height: 860 },
      locale: 'zh-CN'
    });
    const page = await context.newPage();
    page.setDefaultTimeout(9000);
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('request', (request) => {
      if (/\/api\/(?:commands|import)$/.test(request.url())) rejectedWrites.push(request.url());
    });
    await loginThroughForm(page, origin, credentials.get('supervisor'));
    const before = await frame(context, origin);
    const [list] = await Promise.all([
      page.waitForResponse(
        (r) => r.url().endsWith('/api/review') && r.request().method() === 'GET'
      ),
      page.locator('a[href="/review.html"]').click()
    ]);
    assert.equal(list.status(), 200);
    const catalogue = await list.json();
    assert.equal(catalogue.reports.length, 2);
    await page.locator('#tools').waitFor();
    record('RV01', '值班负责人从调度台打开核账入口', {
      actor: catalogue.actor,
      availableReports: catalogue.reports.map((row) => row.id)
    });

    await page.locator('#rosterFile').setInputFiles(demoFile);
    const preview = (await submit(page, '#checkRoster', 'readiness')).result;
    assert.equal(preview.structurallyValid, true);
    assert.deepEqual(
      [preview.counts.flights, preview.counts.staff, preview.counts.tasks],
      [2, 4, 3]
    );
    assert.equal(preview.counts.missingSeats, 5);
    assert.ok((await page.locator('#intakeResult').innerText()).length > 0);
    const checked = await saveDownload(page, '#downloadCheck');
    assert.deepEqual(JSON.parse(checked.text), preview);
    record('RV02', '上传匿名班次、预检并下载结果', {
      status: preview.status,
      counts: preview.counts
    });

    for (const [index, sample] of samples.entries()) {
      const reportFile = file(sample.label + '-服务导出.json');
      const frozen = readJson(reportFile);
      if (index === 0) {
        await page.locator('#sourceFrozen').check();
        await page.locator('#frozenId').selectOption(frozen.id);
      } else {
        await page.locator('#sourceUpload').check();
        await page.locator('#reportFile').setInputFiles(reportFile);
      }
      const blank = await saveDownload(page, '#getTemplate');
      const skeleton = tableRows(blank.text, headings, '主管下载的人工空表');
      assert.equal(skeleton.length, sample.tasks);
      assert.ok(
        skeleton.every(
          (row) =>
            row.data['结算标识'] === frozen.id &&
            row.data['正式参与人次'] === '' &&
            row.data['现场参与人次'] === '' &&
            row.data['责任人或岗位'] === ''
        )
      );
      await page.locator('#manualFile').setInputFiles(file(sample.label + '-人工清点.csv'));
      const comparison = (await submit(page, '#compareManual', 'compare')).result;
      assert.equal(comparison.matched, true);
      assert.deepEqual(comparison.differences, []);
      assert.equal(comparison.software.tasks, sample.tasks);
      assert.equal(comparison.software.gaps, sample.gaps);
      assert.equal(comparison.software.participantCount, sample.official);
      assert.equal(comparison.software.actualParticipantCount, sample.actual);
      assert.deepEqual(comparison.software, comparison.manual);
      const download = await saveDownload(page, '#downloadResult');
      assert.deepEqual(JSON.parse(download.text), comparison);
      record('RV0' + (index + 3), sample.label + '下载独立空表并核验正确清点记录', {
        mode: index === 0 ? '本库冻结报表' : '上传已导出的报表',
        report: frozen.id,
        template: blank.name,
        totals: comparison.software,
        resultDownload: download.name
      });
    }
    await page.locator('#reportFile').setInputFiles(file('交出班-服务导出.json'));
    await page.locator('#manualFile').setInputFiles(file('单独错填现场人次-人工清点.csv'));
    const wrong = (await submit(page, '#compareManual', 'compare')).result;
    assert.equal(wrong.matched, false);
    assert.deepEqual(wrong.differences, [
      { taskId: 'T01', field: '现场参与人次', manual: 2, software: 1 }
    ]);
    const diff = await saveDownload(page, '#downloadResult');
    assert.deepEqual(JSON.parse(diff.text), wrong);
    const visible = await page.locator('#ledgerResult').innerText();
    assert.match(visible, /现场参与人次/);
    assert.match(visible, /T01/);
    record('RV05', '将原班现场人次从1填成2，网页定位并下载差异', wrong.differences);
    await page.locator('#manualFile').setInputFiles(file('交出班-人工清点.csv'));
    const repaired = (await submit(page, '#compareManual', 'compare')).result;
    assert.equal(repaired.matched, true);
    await page.locator('#downloadResult').waitFor();
    await page.locator('#manualFile').setInputFiles({
      name: '误选资料.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('作业代号,人数\r\nT01,2\r\n')
    });
    const [invalid] = await Promise.all([
      page.waitForResponse(
        (r) => r.url().endsWith('/api/review') && r.request().method() === 'POST'
      ),
      page.locator('#compareManual').click()
    ]);
    assert.equal(invalid.status(), 422);
    await page.waitForFunction(() => document.querySelector('#downloadResult').disabled);
    assert.equal((await page.locator('#ledgerResult').innerText()).trim(), '');
    assert.match(await page.locator('#feedback').innerText(), /清点表|表头|缺列/);
    record('RV06', '成功比对后切换为错误表头并重试', {
      response: invalid.status(),
      downloadsDisabled: true,
      previousResultCleared: true
    });

    const permissions = await verifyPermissions(browser, origin, credentials);
    record('RV07', '未登录、调度、现场、只读席位限权', permissions);
    const after = await frame(context, origin);
    assert.equal(after.version, before.version);
    assert.deepEqual(after.view.history, before.view.history);
    assert.deepEqual(after.view.reports, before.view.reports);
    assert.deepEqual(rejectedWrites, []);
    assert.deepEqual(errors, []);
    record('RV08', '预检和对账均保持班次版本、历史及已冻结报告', {
      beforeVersion: before.version,
      afterVersion: after.version,
      snapshots: after.view.reports.length,
      importOrDispatchCalls: 0,
      pageErrors: errors.length
    });
    const result = {
      checkedAt: new Date().toISOString(),
      browser: await page.evaluate(() => navigator.userAgent),
      engineVersion: browser.version(),
      runtime: process.version,
      service: '独立本机服务与临时班次数据库',
      inputs: '交付包匿名班次和两班台账核对样例',
      total: checks.length,
      passed: checks.length,
      checks,
      pageErrors: errors
    };
    const target = process.env.DISPATCH_REVIEW_EVIDENCE;
    if (target) fs.writeFileSync(target, JSON.stringify(result, null, 2) + '\n', 'utf8');
    await context.close();
    return result;
  } finally {
    if (browser) await browser.close();
    if (server?.listening) {
      await new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      });
    }
    if (
      path.dirname(directory) === os.tmpdir() &&
      path.basename(directory).startsWith('airport-review-browser-')
    ) {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }
}
if (require.main === module) {
  run()
    .then((result) =>
      console.log(
        JSON.stringify({
          checks: result.total,
          passed: result.passed,
          pageErrors: result.pageErrors
        })
      )
    )
    .catch((error) => {
      console.error(error.stack);
      process.exitCode = 1;
    });
}
module.exports = { run };
