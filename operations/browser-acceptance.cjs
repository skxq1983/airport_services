'use strict';
const fs = require('node:fs'),
  path = require('node:path'),
  assert = require('node:assert/strict'),
  os = require('node:os');
const app = path.resolve(__dirname, '../app'),
  out = process.env.DISPATCH_BROWSER_ARTIFACTS || os.tmpdir();
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const store = require(path.join(app, 'storage.cjs')),
  domain = require(path.join(app, 'domain.cjs')),
  boot = require(path.join(app, 'server.cjs')).boot;
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'airport-ui-'));
fs.mkdirSync(out, { recursive: true });
const accounts = {
  supervisor: '值班负责人',
  dispatcher: '调度员',
  crew: '现场人员',
  viewer: '核验员'
};
const crypto = require('node:crypto'),
  secrets = {},
  users = {
    supervisor: 'duty-lead',
    dispatcher: 'shift-desk',
    crew: 'field-group',
    viewer: 'shift-read'
  };
const { demoForDay, nextDemoDay } = require(path.join(app, 'demo-date.cjs'));
const seed = demoForDay(
  JSON.parse(fs.readFileSync(path.join(app, 'demo.json'), 'utf8')),
  nextDemoDay()
);
let db = store.dbOpen(data, true);
store.initial(db, seed, domain);
for (const [role] of Object.entries(accounts)) {
  const secret = crypto.randomBytes(20).toString('hex');
  secrets[role] = secret;
  store.makeAccount(db, users[role], role, role === 'crew' ? '地服一组' : '', '', secret);
}
db.close();
const server = boot({ dir: data, port: 0 });
let browser, page;
const errors = [],
  checks = [];
let shiftDay;
async function test() {
  await new Promise((r) => server.once('listening', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  browser = await chromium.launch({
    executablePath: process.env.BROWSER_EXECUTABLE || undefined,
    headless: true,
    args: ['--disable-gpu', '--no-first-run']
  });
  const ctx = await browser.newContext({ viewport: { width: 1300, height: 860 }, locale: 'zh-CN' });
  page = await ctx.newPage();
  page.setDefaultTimeout(9000);
  page.on('pageerror', (e) => errors.push(e.message));
  const b = (n, p = page) => p.getByRole('button', { name: n, exact: true });
  const shot = (name, selector) =>
    process.env.DISPATCH_BROWSER_ARTIFACTS
      ? (selector || page).screenshot({ path: path.join(out, name + '.png') })
      : Promise.resolve();
  const modal = page.getByRole('dialog');
  const tag = (s) => {
    checks.push(s);
    console.log('PASS', s);
  };
  async function login(role) {
    await page.goto(base);
    await page.getByLabel('账号', { exact: true }).fill(users[role]);
    await page.getByLabel('口令').fill(secrets[role]);
    await b('进入工作台').click();
    await page.getByRole('heading', { name: '班次作业台' }).waitFor();
  }
  async function openTask(name) {
    await b('作业台').click();
    await b('查看作业', page.getByRole('row').filter({ hasText: name })).click();
    await modal.getByRole('heading', { name: name, exact: true }).waitFor();
  }
  async function submitted(button) {
    const response = page.waitForResponse(
      (r) => r.url().includes('/api/commands') && r.request().method() === 'POST'
    );
    await b(button, modal).click();
    const r = await response;
    if (r.status() !== 200) throw new Error(button + ' ' + (await r.text()));
    await modal.waitFor({ state: 'hidden' });
    await page.getByText('操作已受理，已显示最新分工。', { exact: true }).waitFor();
  }
  async function assign(name, id, button = '确认派工', old) {
    await openTask(name);
    await b(old ? '替换 ' + old : '选择人选', modal)
      .first()
      .click();
    if (old) await modal.getByLabel('换人原因').fill('班次轮换核实');
    await modal.getByLabel('确认承担人', { exact: true }).selectOption(id);
    await submitted(button);
  }
  async function feedback(name, action, time, staffId) {
    await openTask(name);
    await b('现场反馈', modal).click();
    await modal.getByLabel('现场动作', { exact: true }).selectOption(action);
    if (staffId) await modal.getByLabel('作业人员', { exact: true }).selectOption(staffId);
    await modal.getByLabel('实际发生时刻').fill(shiftDay + 'T' + time);
    await submitted('提交现场反馈');
  }
  await page.goto(base);
  await b('进入工作台').waitFor();
  await shot('login', page.locator('.login'));
  await login('supervisor');
  shiftDay = (await (await page.request.get(base + '/api/state')).json()).view.flights[0].date;
  assert.equal(
    await page
      .locator('.metric strong')
      .allTextContents()
      .then((x) => x.join(',')),
    '3,0,0,5'
  );
  await shot('board', page.locator('#main'));
  tag('真实服务登录、演练三项作业与五个缺额');
  await openTask('到港行李卸载');
  await b('选择人选', modal).click();
  await shot('candidates', modal);
  await b('关闭', modal).click();
  await assign('到港行李卸载', 'P01');
  await assign('到港行李卸载', 'P02');
  await assign('到港行李卸载', 'P04', '确认替换', '保障员乙');
  await assign('到港行李卸载', 'P02', '确认替换', '保障员丁');
  tag('人工派两人并凭原因换回');
  await openTask('到港行李卸载');
  await b('关闭', modal).click();
  await b('退出').click();
  await login('crew');
  assert.equal(await b('操作记录').count(), 0);
  await feedback('到港行李卸载', 'ack', '09:54', 'P01');
  await feedback('到港行李卸载', 'arrive', '09:58', 'P01');
  await feedback('到港行李卸载', 'arrive', '10:00', 'P02');
  await feedback('到港行李卸载', 'start', '10:00');
  await feedback('到港行李卸载', 'pause', '10:08');
  await feedback('到港行李卸载', 'resume', '10:10');
  await feedback('到港行李卸载', 'finish', '10:25');
  tag('班组两个岗位到场、开工、暂停、恢复、完工');
  await b('退出').click();
  await login('supervisor');
  await openTask('到港行李卸载');
  await shot('completed', modal);
  await b('更正实绩', modal).click();
  await modal.getByLabel('更正事项', { exact: true }).selectOption('actualEnd');
  await modal.getByLabel('更正后的实际时刻').fill(shiftDay + 'T10:26');
  await modal.getByLabel('更正原因').fill('交接单复核结束时间');
  await submitted('确认更正');
  tag('主管更正实绩');
  await openTask('卸载复核');
  await b('提出交接', modal).click();
  await modal.getByLabel('接手人', { exact: true }).fill(users.dispatcher);
  await submitted('提交拟交接');
  await b('退出').click();
  await login('dispatcher');
  await openTask('卸载复核');
  await b('确认接手', modal).click();
  await submitted('确认接手责任');
  tag('双账号缺口跟办交接');
  await assign('卸载复核', 'P03');
  await feedback('卸载复核', 'arrive', '10:30', 'P03');
  await feedback('卸载复核', 'start', '10:30');
  await openTask('卸载复核');
  await b('提出交接', modal).click();
  await modal.getByLabel('交出人员', { exact: true }).selectOption('P03');
  const completedWork = '已按交接清单核毕首批行李件数。',
    remainingWork = '请复核末批件数并与交付记录核对。';
  await modal.getByLabel('已做工作', { exact: true }).fill(completedWork);
  await modal.getByLabel('剩余工作', { exact: true }).fill(remainingWork);
  await modal.getByLabel('接手人员', { exact: true }).selectOption('P02');
  await modal.getByLabel('交接时刻').fill(shiftDay + 'T10:33');
  await submitted('提交拟交接');
  await b('退出').click();
  await login('crew');
  await openTask('卸载复核');
  await modal.getByText(completedWork, { exact: true }).waitFor();
  await modal.getByText(remainingWork, { exact: true }).waitFor();
  await b('确认接手', modal).click();
  assert.equal(await modal.getByLabel('已做工作', { exact: true }).inputValue(), completedWork);
  assert.equal(await modal.getByLabel('剩余工作', { exact: true }).inputValue(), remainingWork);
  assert.ok(await modal.getByLabel('剩余工作', { exact: true }).evaluate((node) => node.readOnly));
  await modal.getByLabel('交接时刻').fill(shiftDay + 'T10:35');
  await modal.getByLabel('剩余工作预计结束').fill(shiftDay + 'T10:42');
  await submitted('确认接手责任');
  await openTask('卸载复核');
  await modal.getByText(completedWork, { exact: true }).waitFor();
  await modal.getByText(remainingWork, { exact: true }).waitFor();
  await b('关闭', modal).click();
  tag('指定班组在待接详情、确认表单及接手后均读到两段原文，余项结束时刻已登记');
  await b('退出').click();
  await login('supervisor');
  await openTask('卸载复核');
  await b('撤销作业', modal).click();
  await modal.getByLabel('撤销原因').fill('演练提前终止');
  await modal.getByLabel('决定时刻').fill(shiftDay + 'T10:37');
  await submitted('确认撤销本项');
  await feedback('卸载复核', 'release', '10:40');
  tag('执行中撤销、保留原执行段并收尾释放');
  await b('人员班组').click();
  await b('查看人员', page.getByRole('row').filter({ hasText: '保障员甲' })).click();
  await b('登记缺勤', modal).click();
  await modal.getByLabel('实际离岗').fill(shiftDay + 'T12:00');
  await submitted('确认缺勤');
  await b('查看人员', page.getByRole('row').filter({ hasText: '保障员甲' })).click();
  await b('登记返岗', modal).click();
  await modal.getByLabel('实际返岗').fill(shiftDay + 'T12:25');
  await submitted('确认返岗');
  tag('缺勤与返岗登记');
  await b('航班计划').click();
  await b('变更', page.getByRole('row').filter({ hasText: '演示202' })).click();
  await modal.getByLabel('新机位').fill('A01');
  await submitted('确认调整');
  tag('航班调整与刷新');
  await b('操作记录').click();
  await b('班次结算').click();
  await modal.getByLabel('班次结算标识').fill('演练早班');
  await modal.getByLabel('结算截止').fill(shiftDay + 'T12:35');
  await submitted('保存班次结算');
  await b('查看结算').first().click();
  await shot('report', modal);
  await modal.locator('summary').filter({ hasText: '卸载复核 · 执行交接' }).click();
  await modal.getByText(completedWork, { exact: true }).waitFor();
  await modal.getByText(remainingWork, { exact: true }).waitFor();
  await b('关闭', modal).click();
  await page
    .getByRole('button', { name: /查看版本 / })
    .first()
    .click();
  await modal.getByRole('heading', { name: /历史分工/ }).waitFor();
  await b('关闭', modal).click();
  tag('班次结算明细和旧版本对照');
  await b('退出').click();
  await login('viewer');
  assert.equal(await b('新增作业').count(), 0);
  await openTask('到港行李卸载');
  assert.equal(await b('更正实绩', modal).count(), 0);
  await b('关闭', modal).click();
  await page.setViewportSize({ width: 390, height: 844 });
  const width = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
  assert.ok(width[0] <= width[1] + 1, '窄屏页面溢出' + width);
  tag('核验员只读及窄屏横向容纳');
  assert.deepEqual(errors, []);
  await page.setViewportSize({ width: 1300, height: 860 });
  await b('退出').click();
  await login('supervisor');
  await b('航班计划').click();
  await b('登记航班').click();
  await modal.getByLabel('本航班唯一代号').fill('F88');
  await modal.getByLabel('航班号', { exact: true }).fill('演练808');
  await modal.getByLabel('运行日').fill(shiftDay);
  await modal.getByLabel('预计时刻').fill(shiftDay + 'T15:00');
  await submitted('登记航班');
  await b('作业台').click();
  await page.getByLabel('搜索作业').fill('演练808');
  await b('查看作业', page.getByRole('row').filter({ hasText: '到港行李卸载' })).click();
  await b('选择人选', modal).click();
  assert.ok((await modal.getByText('待核', { exact: true }).count()) > 0);
  await b('关闭', modal).click();
  tag('新航班自动形成作业、机位未核候选为待核');
  await b('航班计划').click();
  await b('变更', page.getByRole('row').filter({ hasText: '演练808' })).click();
  await modal.getByLabel('新机位').fill('A01');
  await modal.getByLabel('确认变更时刻').fill(shiftDay + 'T13:30');
  await submitted('确认调整');
  await b('作业台').click();
  await b('新增作业').click();
  await modal.getByLabel('所属航班', { exact: true }).selectOption('F88');
  await modal.getByLabel('作业唯一代号').fill('T88');
  await modal.getByLabel('作业名称').fill('临时检查');
  await modal.getByLabel('预计开始').fill(shiftDay + 'T15:30');
  await modal.getByLabel('预计结束').fill(shiftDay + 'T15:45');
  await modal.getByLabel('岗位名称').fill('监装');
  for (const label of ['最晚到位口径', '最晚完成口径'])
    await modal.getByLabel(label, { exact: true }).selectOption('notApplicable');
  await submitted('登记作业');
  await openTask('临时检查');
  await b('调整作业条件', modal).click();
  await modal.getByLabel('最晚完成口径', { exact: true }).selectOption('fixed');
  await modal.getByLabel('最晚完成（北京时间）', { exact: true }).fill(shiftDay + 'T16:00');
  await b('增加外部前序', modal).click();
  await modal.getByLabel('前序事项名称').fill('现场交付确认');
  await modal.getByLabel('前序责任方').fill('演练协作岗');
  await modal.getByLabel('预计完成时刻').fill(shiftDay + 'T15:20');
  await modal.getByLabel('调整原因').fill('新增现场协调事项');
  await submitted('保存调整');
  await openTask('临时检查');
  await b('确认完成', modal).click();
  await modal.getByLabel('实际完成时刻').fill(shiftDay + 'T15:20');
  await submitted('确认完成');
  tag('手工加项、调整时限、外部前序预计及实际确认');
  await openTask('临时检查');
  await b('选择人选', modal).click();
  assert.ok((await modal.getByText('不可派', { exact: true }).count()) > 0);
  assert.ok((await modal.getByText('可派', { exact: true }).count()) > 0);
  await b('关闭', modal).click();
  await assign('临时检查', 'P02');
  await feedback('临时检查', 'depart', '15:20', 'P02');
  await openTask('临时检查');
  await b('现场反馈', modal).click();
  await modal.getByLabel('现场动作', { exact: true }).selectOption('locate');
  await modal.getByLabel('作业人员', { exact: true }).selectOption('P02');
  await modal.getByLabel('已核实的实际位置').fill('A01');
  await modal.getByLabel('实际发生时刻').fill(shiftDay + 'T15:25');
  await submitted('提交现场反馈');
  tag('同时显示可派和不可派、确认出发及核实在途实际位置');
  await b('作业台').click();
  await b('导入班次').click();
  await modal.getByLabel('选择班次文件').setInputFiles({
    name: '演练班次.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(seed))
  });
  await modal.getByText(/将导入 2 个航段/).waitFor();
  await modal.getByLabel('我已核对替换范围').check();
  const imported = page.waitForResponse((r) => r.url().endsWith('/api/import'));
  await b('确认导入', modal).click();
  assert.equal((await imported).status(), 200);
  await modal.waitFor({ state: 'hidden' });
  await page.getByText('操作已受理，已显示最新分工。', { exact: true }).waitFor();
  assert.equal(
    await page
      .locator('.metric strong')
      .allTextContents()
      .then((x) => x.join(',')),
    '3,0,0,5'
  );
  tag('主管预览并确认导入、班次回到三项五个缺额');
  const extraActions = [];
  await require('./browser-workflow-cases.cjs')({
    page,
    base,
    seed,
    shiftDay,
    users,
    modal,
    b,
    login,
    openTask,
    submitted,
    assign,
    feedback,
    record(action, observed) {
      extraActions.push(action);
      tag(observed);
    }
  });
  assert.deepEqual(errors, []);
  if (process.env.DISPATCH_BROWSER_EVIDENCE) {
    const actions = [
      '以负责人登录初始化演练班次，核对顶部四项统计。',
      '为到港卸载逐个确认 P01、P02，凭换人原因将乙换成丁并换回。',
      '以班组身份逐人反馈，在开工后依次暂停、恢复、完工。',
      '负责人将已记录的实际结束修正为 10:26，并登记原因。',
      '提出缺口责任交接，切换到指定调度账号确认。',
      '将进行中的监装岗位从 P03 交给 P02，指定班组填实际接手与余项结束时刻。',
      '在进行中的作业登记撤销，再反馈收尾完成。',
      '登记人员离岗并录入实际返岗时刻。',
      '在航班计划调整出港航班机位。',
      '生成班次结算，打开结算及相应历史分工。',
      '只读账号核对详情，将视窗调整为 390 × 844。',
      '新增无机位航班，查看自动生成作业及候选结论。',
      '手工新建作业，设置最晚完成和外部前序，登记实际确认。',
      '核对同一岗位的可派及不可派人选，登记出发与人员位置。',
      '选择完整演练班次，核对数量和替换范围并确认导入。'
    ];
    const agent = await page.evaluate(() => navigator.userAgent),
      edge = /Edg\/([\d.]+)/.exec(agent);
    const evidence = {
      checkedAt: new Date().toISOString(),
      browser: edge ? 'Microsoft Edge ' + edge[1] : 'Chromium ' + browser.version(),
      engineVersion: browser.version(),
      runtime: process.version,
      service: '本地隔离的真实服务与班次数据库',
      testData: '随包匿名演练班次',
      shiftDay,
      cases: checks.map((observed, i) => ({
        case: i + 1,
        action: actions.concat(extraActions)[i],
        result: '通过',
        observed
      })),
      pageErrors: errors,
      replay:
        '使用交付运行环境、已安装的 Playwright 和 Chromium 浏览器，从交付目录运行 node operations/browser-acceptance.cjs。PLAYWRIGHT_MODULE 可指定本机模块目录，BROWSER_EXECUTABLE 可指定浏览器程序。DISPATCH_BROWSER_EVIDENCE 可指定新报告路径，DISPATCH_BROWSER_ARTIFACTS 可指定截图目录。测试在独立临时班次中执行。'
    };
    fs.writeFileSync(
      process.env.DISPATCH_BROWSER_EVIDENCE,
      JSON.stringify(evidence, null, 2) + '\n',
      'utf8'
    );
  }
  console.log(JSON.stringify({ passed: checks.length, pageErrors: errors }));
}
test()
  .catch(async (e) => {
    console.error(e.stack);
    if (page && process.env.DISPATCH_BROWSER_ARTIFACTS)
      await page.screenshot({ path: path.join(out, 'failure.png') }).catch(() => {});
    process.exitCode = 1;
  })
  .finally(async () => {
    if (browser) await browser.close();
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    });
    if (path.dirname(data) === os.tmpdir() && path.basename(data).startsWith('airport-ui-'))
      fs.rmSync(data, { recursive: true, force: true });
  });
