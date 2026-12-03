'use strict';
const assert = require('node:assert/strict');
/**
 * Each arrangement is loaded through the same supervisor import form available
 * to the operator. Commands, refusals and observations all use normal controls.
 */
module.exports = async function verifyWorkflows(context) {
  const {
    page,
    seed,
    shiftDay,
    users,
    b,
    modal,
    login,
    openTask,
    submitted,
    assign,
    feedback,
    record
  } = context;
  const stamp = (time) => shiftDay + 'T' + time;
  const zoned = (time) => stamp(time) + ':00+08:00';
  const label = (name, exact = false) => modal.getByLabel(name, { exact });
  const row = (text, root = page) => root.getByRole('row').filter({ hasText: text });
  const close = () => b('关闭', modal).click();
  async function loadRoster(roster) {
    await b('作业台').click();
    await page.getByLabel('搜索作业').fill('');
    await page.getByLabel('作业筛选').selectOption('all');
    await page.getByLabel('班次范围').selectOption('');
    await b('导入班次').click();
    await label('选择班次文件').setInputFiles({
      name: '演练分工.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(roster))
    });
    await modal.getByText(/将导入 .* 个航段/).waitFor();
    await label('我已核对替换范围').check();
    const imported = page.waitForResponse((response) => response.url().endsWith('/api/import'));
    await b('确认导入', modal).click();
    const response = await imported;
    assert.equal(response.status(), 200, await response.text());
    await modal.waitFor({ state: 'hidden' });
    await page.getByText('操作已受理，已显示最新分工。', { exact: true }).waitFor();
  }
  async function refused(button, why) {
    const submitted = page.waitForResponse((response) => response.url().endsWith('/api/commands'));
    await b(button, modal).click();
    const response = await submitted;
    assert.ok(response.status() >= 400, '不符合条件时应拒绝提交');
    const detail = await response.text();
    assert.match(detail, why);
    await modal.waitFor();
    return detail;
  }
  async function switchRole(role) {
    await b('退出').click();
    await login(role);
  }
  function simpleTask(proto, id, name, stand, begin, end, due) {
    return {
      ...structuredClone(proto),
      id,
      name,
      stand,
      start: zoned(begin),
      end: zoned(end),
      latestArrival: zoned(due),
      dependsOn: [],
      needs: { 装卸: 1 },
      missingLimitPolicy: { arrival: 'unknown', completion: 'notApplicable' }
    };
  }
  const roster = structuredClone(seed);
  roster.templates = [];
  roster.tasks = [
    simpleTask(seed.tasks[0], 'T01', '插入早段', 'A01', '09:20', '09:45', '09:20'),
    simpleTask(seed.tasks[2], 'T03', '保留后段', 'B02', '10:10', '10:35', '09:55')
  ];
  await loadRoster(roster);
  await assign('保留后段', 'P01');
  await openTask('插入早段');
  await b('选择人选', modal).click();
  const priorPerson = row('保障员甲', modal);
  await priorPerson.getByText('不可派', { exact: true }).waitFor();
  await priorPerson.locator('summary').filter({ hasText: '后段转场' }).click();
  await priorPerson.getByText('10:00', { exact: false }).first().waitFor();
  await priorPerson.getByText('09:55', { exact: false }).first().waitFor();
  assert.ok((await priorPerson.innerText()).includes('晚 5 分钟'));
  assert.equal(await label('确认承担人', true).locator('option[value="P01"]').count(), 0);
  await close();
  await openTask('保留后段');
  await b('替换 保障员甲', modal).waitFor();
  await close();
  record(
    '先派后段，再插入提前到位不能满足的早段，展开后段转场计算。',
    '09:45离开后最早10:00抵达，晚于09:55五分钟；候选不可选，后段原派甲仍在。'
  );
  await openTask('保留后段');
  await b('调整作业条件', modal).click();
  await label('最晚到位（北京时间）', true).fill(stamp('10:00'));
  await label('调整原因').fill('机场核实允许十点到位');
  await submitted('保存调整');
  await openTask('插入早段');
  await b('选择人选', modal).click();
  await priorPerson.getByText('可派', { exact: true }).waitFor();
  await priorPerson.locator('summary').filter({ hasText: '前段转场' }).click();
  await priorPerson.locator('summary').filter({ hasText: '后段转场' }).click();
  const qualification = priorPerson.locator('summary').filter({ hasText: '岗位资质' });
  await qualification.click();
  await priorPerson.getByText('全段覆盖', { exact: true }).waitFor();
  assert.ok((await priorPerson.innerText()).includes('余 0 分钟'));
  await label('确认承担人', true).selectOption('P01');
  await submitted('确认派工');
  for (const name of ['插入早段', '保留后段']) {
    await openTask(name);
    await b('替换 保障员甲', modal).waitFor();
    await close();
  }
  record(
    '把后段到位要求调到10:00，查看前后段证据并再次插单。',
    '后段时限余量为零，甲可派，提交后两项正式分工同时保留。'
  );
  const ambiguous = structuredClone(seed);
  ambiguous.templates = [];
  ambiguous.flights.push({
    ...ambiguous.flights[0],
    id: 'F77',
    direction: 'departure',
    stand: 'C07'
  });
  await loadRoster(ambiguous);
  await assign('到港行李卸载', 'P01');
  await b('航班计划').click();
  async function register(id, stand) {
    await b('登记待核通知').click();
    await label('通知编号').fill(id);
    await label('来报航班号').fill(ambiguous.flights[0].number);
    await label('来报机位').fill(stand);
    await label('待核事项').fill('同号航班机位来报，方向待现场确认');
    await submitted('保存待核通知');
  }
  async function resolve(id, target, mode) {
    await b('查看通知', row(id)).click();
    await modal.getByText('F01', { exact: true }).waitFor();
    await modal.getByText('F77', { exact: true }).waitFor();
    await b('认领通知', modal).click();
    await submitted('确认认领');
    await b('查看通知', row(id)).click();
    await b('核实并销项', modal).click();
    await label('核实后的航段', true).selectOption(target);
    await label('处置方式', true).selectOption(mode);
    await label('核实依据').fill('值班席核实离港方向及现场机位');
    await submitted('确认销项');
  }
  await register('N-71', 'B02');
  await register('N-71', 'B02');
  assert.equal(await row('N-71').count(), 1);
  await openTask('到港行李卸载');
  await b('替换 保障员甲', modal).waitFor();
  await close();
  await b('航班计划').click();
  await resolve('N-71', 'F77', 'apply');
  const flightRows = page.getByRole('row').filter({ hasText: ambiguous.flights[0].number });
  assert.ok((await flightRows.filter({ hasText: '离港' }).innerText()).includes('B02'));
  assert.ok((await flightRows.filter({ hasText: '进港' }).innerText()).includes('A01'));
  await register('N-72', 'C08');
  await resolve('N-72', 'F77', 'superseded');
  assert.ok((await flightRows.filter({ hasText: '离港' }).innerText()).includes('B02'));
  await page.getByLabel('通知状态').selectOption('resolved');
  assert.equal(await b('查看通知').count(), 2);
  record(
    '登记、重报同号待核通知，认领后只更新经核实航段；对被取代的旧通知单独销项。',
    '重复来报仅一项待办，核实前原分工保留；离港机位变更，进港保留原位，取代通知不回写机位。'
  );
  await loadRoster(seed);
  await openTask('到港行李卸载');
  await b('调整作业条件', modal).click();
  await label('最晚到位口径', true).selectOption('unknown');
  await label('调整原因').fill('等机场核对到位边界');
  await submitted('保存调整');
  await openTask('到港行李卸载');
  await b('选择人选', modal).click();
  await row('保障员甲', modal).getByRole('cell', { name: '待核', exact: true }).waitFor();
  assert.equal(await b('确认派工', modal).count(), 0);
  await close();
  await openTask('到港行李卸载');
  await b('调整作业条件', modal).click();
  await label('最晚到位口径', true).selectOption('fixed');
  await label('最晚到位（北京时间）', true).fill(stamp('10:00'));
  await label('人数', true).fill('3');
  await label('调整原因').fill('三人作业并明确最晚到位');
  await submitted('保存调整');
  for (const id of ['P01', 'P02']) await assign('到港行李卸载', id);
  await openTask('到港行李卸载');
  await b('调整作业条件', modal).click();
  await label('人数', true).fill('1');
  await label('调整原因').fill('核对已有两名承担人时的下调');
  await refused('保存调整', /名额|人数|人已确认/);
  await close();
  await openTask('到港行李卸载');
  await modal.getByText('装卸 · 需 3 人', { exact: true }).waitFor();
  await b('替换 保障员甲', modal).waitFor();
  await b('替换 保障员乙', modal).waitFor();
  await close();
  record(
    '将已建作业到位时限改为待核，再给出已核时刻并扩容到三人，尝试缩为一人。',
    '时限待核时无法派工；确认时限后保留两人一缺额，下调到不足已派人数被拒。'
  );
  await openTask('到港行李卸载');
  await b('登记回查', modal).first().click();
  await label('缺口跟办账号').fill(users.dispatcher);
  // The workbench compares due contacts with Beijing wall time, including
  // when the roster is a rehearsal for tomorrow. Both contacts are in the past.
  const pastBeijing = (minutes) =>
    new Date(Date.now() + (480 - minutes) * 60000).toISOString().slice(0, 16);
  await label('本次联系时刻').fill(pastBeijing(20));
  await label('下一次联系时刻').fill(pastBeijing(5));
  await label('联系结果及下一动作').fill('联系邻近班组，等候调配答复');
  await submitted('保存回查安排');
  await b('作业台').click();
  await page.getByLabel('作业筛选').selectOption('contact');
  const gapRow = row('到港行李卸载');
  await b('查看作业', gapRow).click();
  const gap = modal.locator('section').filter({ hasText: '缺额回查' });
  await gap.getByText('到期回查', { exact: true }).waitFor();
  await gap.locator('summary').filter({ hasText: '历次联系' }).click();
  await gap.getByText('联系邻近班组，等候调配答复', { exact: true }).last().waitFor();
  await gap.getByText(users.dispatcher, { exact: true }).last().waitFor();
  await close();
  await page.getByLabel('作业筛选').selectOption('all');
  record(
    '登记岗位缺额的跟办人、联系结论和再次联系时点，切换到期回查筛选。',
    '三名需求、两名已派的作业被列入到期回查，可追溯本次联系时刻、责任人和记录。'
  );
  async function offerGap(target, time, reason) {
    await openTask('到港行李卸载');
    await b('提出交接', modal).click();
    await label('接手人', true).fill(target);
    await label('交接时刻').fill(stamp(time));
    await label('下一次核查时刻').fill(stamp('09:30'));
    await label('接班班次', true).fill('接班乙');
    if (reason) await label('改投原因').fill(reason);
    await submitted('提交拟交接');
  }
  await offerGap('误填值班席', '08:15');
  await offerGap(users.dispatcher, '08:16', '原席位已撤销，转交当班调度');
  await openTask('到港行李卸载');
  await modal
    .getByText(/原席位已撤销/)
    .first()
    .waitFor();
  assert.equal(await b('确认接手', modal).count(), 0);
  await close();
  await switchRole('dispatcher');
  await openTask('到港行李卸载');
  await b('确认接手', modal).click();
  await label('交接时刻').fill(stamp('08:18'));
  await submitted('确认接手责任');
  await openTask('到港行李卸载');
  await modal.getByText('接班乙', { exact: true }).first().waitFor();
  await close();
  await switchRole('supervisor');
  record(
    '缺口交接先发至错误席位，填写改投原因，指定调度登录确认并接过下一次回查。',
    '改投留有原因；指定方接手后作业归属接班乙，缺口继续有责任人和核查时刻。'
  );
  await verifyMoveAndReport({
    page,
    seed,
    shiftDay,
    users,
    b,
    modal,
    label,
    close,
    row,
    openTask,
    submitted,
    assign,
    feedback,
    record,
    loadRoster,
    refused,
    switchRole
  });
  await verifyStaffAndLeg({
    page,
    seed,
    shiftDay,
    users,
    b,
    modal,
    label,
    close,
    row,
    openTask,
    submitted,
    assign,
    feedback,
    record,
    loadRoster,
    refused,
    switchRole
  });
  await verifyCoordination({
    page,
    seed,
    shiftDay,
    users,
    b,
    modal,
    label,
    close,
    row,
    openTask,
    submitted,
    assign,
    feedback,
    record,
    loadRoster,
    refused,
    switchRole
  });
};
async function verifyMoveAndReport(context) {
  const {
    page,
    seed,
    shiftDay,
    users,
    b,
    modal,
    label,
    close,
    row,
    openTask,
    submitted,
    assign,
    feedback,
    record,
    loadRoster,
    refused,
    switchRole
  } = context;
  const stamp = (time) => shiftDay + 'T' + time;
  const roster = structuredClone(seed);
  roster.tasks[0].needs = { 装卸: 1 };
  await loadRoster(roster);
  const task = '到港行李卸载';
  await openTask(task);
  await b('登记归属班次', modal).click();
  await label('归属班次', true).fill('机坪早班');
  await label('归属依据').fill('实际值班分组');
  await label('登记时刻').fill(stamp('08:05'));
  await submitted('保存归属班次');
  await assign(task, 'P01');
  await feedback(task, 'arrive', '09:55', 'P01');
  await feedback(task, 'start', '10:00');
  async function changeFlight(stand, time) {
    await b('航班计划').click();
    await b('变更', row(roster.flights[0].number)).click();
    await label('新机位').fill(stand);
    await label('确认变更时刻').fill(stamp(time));
    await submitted('确认调整');
  }
  await changeFlight('B02', '10:02');
  await openTask(task);
  await b('确认继续原位', modal).click();
  await label('继续在原机位办理的依据').fill('原位尚有首批行李，先在原位完成清点');
  await label('现场核实时刻').fill(stamp('10:03'));
  await submitted('登记原位决定');
  await openTask(task);
  await modal.getByText('原位尚有首批行李，先在原位完成清点', { exact: true }).waitFor();
  await close();
  await changeFlight('A01', '10:04');
  await changeFlight('B02', '10:05');
  await openTask(task);
  await b('登记在办迁位', modal).click();
  await label('迁往机位').fill('B02');
  await label('离开原机位时刻').fill(stamp('10:06'));
  await label('抵达新机位时刻').fill(stamp('10:07'));
  await label('余项预计结束时刻').fill(stamp('10:45'));
  await label('原位已做工作').fill('原位首批行李已清点');
  await label('新机位待做工作').fill('新位复核尾批件数');
  await refused('确认在办迁位', /通行时间|最早/);
  await label('抵达新机位时刻').fill(stamp('10:21'));
  await submitted('确认在办迁位');
  await openTask(task);
  const moved = modal.locator('section').filter({ hasText: '现场迁位记录' });
  await moved.getByText('A01 → B02', { exact: true }).waitFor();
  await moved.getByText('原位首批行李已清点', { exact: true }).waitFor();
  await moved.getByText('新位复核尾批件数', { exact: true }).waitFor();
  await close();
  record(
    '航班改机位后先确认继续原位；下一次通知后分别试报一分钟和十五分钟的实际迁位。',
    '留在原机位的依据保留；不足有向通行时长被拒，满足十五分钟后按原位已做和新位余项分段。'
  );
  await openTask(task);
  await b('撤销作业', modal).click();
  await label('撤销原因').fill('试运行收尾交还设施');
  await label('决定时刻').fill(stamp('10:22'));
  await submitted('确认撤销本项');
  await openTask(task);
  await b('提出交接', modal).click();
  await label('交出人员', true).selectOption('P01');
  await label('接手人员', true).selectOption('P02');
  await label('已做工作', true).fill('已完成原位和新位首轮清点');
  await label('剩余工作', true).fill('收回作业设备并反馈释放');
  await label('下一次核查时刻').fill(stamp('10:44'));
  await label('接班班次', true).fill('机坪接班');
  await label('交接时刻').fill(stamp('10:23'));
  await submitted('提交拟交接');
  await switchRole('crew');
  await openTask(task);
  await b('确认接手', modal).click();
  assert.equal(await label('剩余工作', true).inputValue(), '收回作业设备并反馈释放');
  await label('交接时刻').fill(stamp('10:25'));
  await label('剩余工作预计结束').fill(stamp('10:45'));
  await submitted('确认接手责任');
  await openTask(task);
  await modal.getByText('撤销收尾中', { exact: true }).waitFor();
  await modal.getByText('机坪接班', { exact: true }).first().waitFor();
  await close();
  await switchRole('supervisor');
  record(
    '在撤销收尾中移交执行责任，接手班组核对已做、余项、接班及到期时刻后确认。',
    '原执行人员留下实际作业段，接手后仍为撤销收尾中，接班归属及余项责任可查。'
  );
  async function settle(scope, identifier, time) {
    await b('操作记录').click();
    await b('班次结算').click();
    await label('核账班次', true).selectOption(scope);
    await label('班次结算标识').fill(identifier);
    await label('结算截止').fill(stamp(time));
    await submitted('保存班次结算');
    await b('查看结算', row(identifier)).click();
    await modal.getByText(scope, { exact: true }).first().waitFor();
  }
  async function download() {
    const waiting = page.waitForEvent('download');
    await b('导出本次核账', modal).click();
    const download = await waiting;
    assert.match(download.suggestedFilename(), /核账\.json$/);
    const file = await download.createReadStream(),
      chunks = [];
    for await (const chunk of file) chunks.push(chunk);
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }
  await settle('机坪早班', '早班核账', '10:27');
  const earlier = await download();
  await close();
  await settle('机坪接班', '接班核账', '10:28');
  const snapshot = await download();
  assert.equal(earlier.scopeShiftId, '机坪早班');
  assert.equal(snapshot.scopeShiftId, '机坪接班');
  for (const report of [earlier, snapshot]) {
    assert.deepEqual(
      report.rows.map((item) => item.id),
      ['T01']
    );
    assert.equal(report.summary.participantCount, report.rows[0].participantCount);
    assert.equal(report.summary.actualParticipantCount, report.rows[0].actualParticipantCount);
  }
  assert.ok(earlier.rows[0].participantIds.includes('P01'));
  assert.ok(snapshot.rows[0].participantIds.includes('P02'));
  assert.match(snapshot.rows[0].nextAction, /收尾/);
  const columnNames = await modal.getByRole('columnheader').allTextContents();
  const responsibilityColumn = columnNames.indexOf('下一动作责任');
  assert.ok(responsibilityColumn >= 0);
  const savedRow = row('T01', modal).getByRole('cell');
  assert.equal(
    await savedRow.nth(responsibilityColumn).innerText(),
    snapshot.rows[0].nextOwner || snapshot.rows[0].owner
  );
  assert.equal(Date.parse(snapshot.rows[0].nextDueAt), Date.parse(stamp('10:44') + ':00+08:00'));
  assert.equal(Date.parse(snapshot.asOf), Date.parse(stamp('10:28') + ':00+08:00'));
  await close();
  await feedback(task, 'release', '10:38');
  await b('操作记录').click();
  await b('查看结算', row('接班核账')).click();
  assert.deepEqual(await download(), snapshot);
  await close();
  record(
    '分别结算交出班与接班，导出两份核账，后续释放收尾人员后重新下载原结算。',
    '仅含对应班次的一项任务，正式人次、现场人次、下一动作与10:44到期时间可查；再次下载与原快照完全一致。'
  );
  await switchRole('viewer');
  await b('航班计划').click();
  assert.equal(await b('登记待核通知').count(), 0);
  await b('作业台').click();
  await openTask('出港行李装载');
  for (const button of ['登记回查', '调整作业条件', '登记归属班次']) {
    assert.equal(await b(button, modal).count(), 0);
  }
  await close();
  record(
    '使用核验员登录查看新增通知队列和作业详情。',
    '核验岗位可读业务记录，页面未提供认领、回查、名额调整或班次变更入口。'
  );
}

async function verifyStaffAndLeg(context) {
  const {
    page,
    seed,
    shiftDay,
    modal,
    b,
    label,
    close,
    row,
    openTask,
    submitted,
    assign,
    feedback,
    record,
    loadRoster,
    switchRole
  } = context;
  const stamp = (clock) => shiftDay + 'T' + clock;
  const iso = (clock) => stamp(clock) + ':00+08:00';
  const task = '到港行李卸载';
  await switchRole('supervisor');
  await loadRoster(seed);
  await assign(task, 'P01');
  await assign(task, 'P02');
  async function staffForm() {
    await b('人员班组').click();
    await b('查看人员', row('保障员甲')).click();
    await b('调整人员条件', modal).click();
  }
  async function saveStaff(reason, time) {
    await label('条件调整依据').fill(reason);
    await label('调整生效时刻').fill(stamp(time));
    await submitted('保存人员条件');
  }
  async function candidate(expected) {
    await openTask(task);
    await b('替换 保障员乙', modal).waitFor();
    await b('选择人选', modal).first().click();
    await row('保障员甲', modal).getByRole('cell', { name: expected, exact: true }).waitFor();
    await close();
  }
  await staffForm();
  await label('资格核实状态', true).selectOption('unknown');
  await saveStaff('岗位授权材料待重新核对', '08:10');
  await candidate('待核');
  await staffForm();
  await label('资格核实状态', true).selectOption('confirmed');
  await b('移除这条岗位授权', modal).click();
  await saveStaff('机场确认暂无有效岗位资格', '08:11');
  await candidate('不可派');
  record(
    '已派甲、乙后将甲的资格改为待核，再明确核实为空授权。',
    '甲依次为待核和不可派，受到影响的甲转为缺额，乙的原正式分工保留。'
  );

  await staffForm();
  await b('增加岗位授权', modal).click();
  await label('授权岗位名称', true).fill('装卸');
  await label('资格生效时刻').fill(stamp('08:00'));
  await label('资格截止时刻').fill(stamp('18:00'));
  await label('适用航班范围', true).selectOption('list');
  await label('授权航班号').fill(seed.flights[1].number);
  await saveStaff('仅获离港指定航班授权', '08:12');
  await candidate('不可派');
  await staffForm();
  await b('增加岗位授权', modal).click();
  await label('授权岗位名称', true).last().fill('装卸');
  await label('资格生效时刻').last().fill(stamp('08:00'));
  await label('资格截止时刻').last().fill(stamp('18:00'));
  await label('适用航班范围', true).last().selectOption('list');
  await label('授权航班号').last().fill(seed.flights[0].number);
  await label('可用时段核实状态', true).selectOption('unknown');
  await saveStaff('增加进港授权，值班时间尚待核实', '08:13');
  await candidate('待核');
  await staffForm();
  await label('可用时段核实状态', true).selectOption('confirmed');
  await saveStaff('已核对值班时段', '08:14');
  await candidate('可派');
  await assign(task, 'P01');
  record(
    '填写两条不同航班范围的岗位授权，分别核验仅限其他航班、时段待核、全部已核实的情形。',
    '同岗位的不同航班授权独立生效；仅获其他航班授权不可派，时段待核无法确认，完全覆盖后可重新派工。'
  );

  await openTask(task);
  await b('调整作业条件', modal).click();
  await label('最晚到位口径', true).selectOption('fixed');
  await label('最晚到位（北京时间）', true).fill(stamp('09:50'));
  await label('调整原因').fill('航班保障须提前十分钟到位');
  await submitted('保存调整');
  await b('航班计划').click();
  await b('变更', row(seed.flights[0].number)).click();
  await label('新预计时刻').fill(stamp('10:20'));
  const preview = row(task, modal);
  assert.match(await preview.innerText(), /09:50/);
  assert.match(await preview.innerText(), /10:10/);
  await label('确认变更时刻').fill(stamp('08:20'));
  await submitted('确认调整');
  await openTask(task);
  assert.match(
    await modal.getByText('最晚到位', { exact: true }).locator('..').innerText(),
    /10:10/
  );
  await b('替换 保障员甲', modal).waitFor();
  await close();
  record(
    '将航班从10:00改为10:20，提交前后核对有提前到位要求的待开工作业。',
    '改时预览和提交后的详情均显示最晚到位从09:50移至10:10；已有可行分工保留。'
  );

  const roster = structuredClone(seed);
  roster.tasks[0].needs = { 装卸: 1 };
  roster.tasks[1].dependsOn = [];
  roster.tasks.push({
    ...structuredClone(roster.tasks[2]),
    id: 'T共享',
    name: '两航段共用保障',
    flightId: 'F01',
    linkedFlightIds: ['F02'],
    start: iso('11:40'),
    end: iso('12:10')
  });
  roster.tasks.push({
    ...structuredClone(roster.tasks[0]),
    id: 'T结',
    name: '已完现场清点',
    start: iso('08:30'),
    end: iso('08:40')
  });
  await loadRoster(roster);
  await assign('已完现场清点', 'P01');
  await feedback('已完现场清点', 'arrive', '08:30', 'P01');
  await feedback('已完现场清点', 'start', '08:30');
  await feedback('已完现场清点', 'finish', '08:40');
  await assign(task, 'P01');
  await feedback(task, 'arrive', '10:00', 'P01');
  await feedback(task, 'start', '10:00');
  await b('航班计划').click();
  const flightRow = row(seed.flights[0].number);
  await b('撤销本航段后续保障', flightRow).click();
  for (const [name, reason] of [
    [task, /转入撤销收尾/],
    ['两航段共用保障', /保留共用/],
    ['卸载复核', /释放原分工/],
    ['已完现场清点', /保留已结/]
  ]) {
    assert.match(await row(name, modal).innerText(), reason);
  }
  await label('航段撤销依据').fill('已核实该进港航段的后续保障取消');
  await label('航段决定时刻').fill(stamp('10:05'));
  await submitted('确认撤销本航段后续保障');
  await flightRow.getByText('后续保障已撤销', { exact: true }).waitFor();
  assert.equal(await b('撤销本航段后续保障', flightRow).count(), 0);
  for (const [name, status] of [
    [task, '撤销收尾中'],
    ['卸载复核', '已撤销'],
    ['两航段共用保障', '待开工'],
    ['已完现场清点', '已完成'],
    ['出港行李装载', '待开工']
  ]) {
    await openTask(name);
    await modal.getByText(status, { exact: true }).first().waitFor();
    await close();
  }
  await b('作业台').click();
  await b('新增作业').click();
  await label('所属航班', true).selectOption('F01');
  await label('作业唯一代号').fill('T补充');
  await label('作业名称').fill('撤销通知后新增清点');
  await label('预计开始').fill(stamp('12:20'));
  await label('预计结束').fill(stamp('12:40'));
  await label('岗位名称').fill('装卸');
  await submitted('登记作业');
  await b('航班计划').click();
  await flightRow.getByText('已有撤销决定，另有新增事项', { exact: true }).waitFor();
  await b('查看作业', flightRow).click();
  assert.equal(await page.getByLabel('航段范围', { exact: true }).inputValue(), 'F01');
  await row('撤销通知后新增清点').getByText('待开工', { exact: true }).waitFor();
  await b('航班计划').click();
  await b('撤销本航段后续保障', flightRow).click();
  await label('航段撤销依据').fill('机场另行确认后加清点停止办理');
  await label('航段决定时刻').fill(stamp('10:12'));
  await submitted('确认撤销本航段后续保障');
  await openTask('撤销通知后新增清点');
  await modal.getByText('已撤销', { exact: true }).first().waitFor();
  await close();
  record(
    '核实整航段取消的五类作业去向，再为同航段登记新的独立事项并按新决定办理。',
    '独占未开工项撤销，在办转入收尾；已完实绩、共用及无关作业保留。新清点保持待开工，另行确认后才撤销。'
  );
  await switchRole('viewer');
  await b('人员班组').click();
  await b('查看人员', row('保障员甲')).click();
  assert.equal(await b('调整人员条件', modal).count(), 0);
  await close();
  await b('航班计划').click();
  assert.equal(await b('撤销本航段后续保障').count(), 0);
}

async function verifyCoordination(context) {
  const {
    page,
    seed,
    b,
    modal,
    label,
    close,
    openTask,
    submitted,
    record,
    loadRoster,
    switchRole
  } = context;
  const domain = require('../app/domain.cjs');
  const origin = Math.floor(Date.now() / 60000) * 60000;
  const at = (minutes) => new Date(origin + minutes * 60000).toISOString();
  const local = (minutes) => new Date(origin + (480 + minutes) * 60000).toISOString().slice(0, 16);
  let roster = structuredClone(seed);
  roster.asOf = at(-70);
  roster.templates = [];
  roster.tasks = roster.tasks.slice(0, 1);
  roster.tasks[0].start = at(-40);
  roster.tasks[0].end = at(-18);
  roster.tasks[0].needs = { 装卸: 1 };
  roster.flights = roster.flights.slice(0, 1);
  roster.flights[0].scheduledAt = at(-40);
  roster.flights[0].date = local(-40).slice(0, 10);
  for (const person of roster.staff) {
    person.availableFrom = at(-110);
    person.availableTo = at(person.id === 'P01' ? -15 : 120);
    for (const grant of person.skills) {
      grant.from = at(-110);
      grant.to = at(120);
    }
  }
  // Preparation uses the domain's real transitions, so the supervisor opens
  // an already-running case with an actual dispatch, arrival and pending offer.
  const actor = { id: '上一席位', role: 'dispatcher' };
  const prepared = (minutes, command) => {
    roster = domain.apply(roster, { ...command, taskId: 'T01', at: at(minutes) }, actor);
  };
  prepared(-65, { type: 'assign', staffId: 'P01', role: '装卸' });
  prepared(-41, { type: 'progress', staffId: 'P01', action: 'arrive' });
  prepared(-40, { type: 'progress', action: 'start' });
  prepared(-25, {
    type: 'offerHandover',
    kind: 'execution',
    fromStaffId: 'P01',
    to: 'P02',
    completedWork: '首批已清点',
    remainingWork: '接手复核余件',
    nextCheckAt: at(-20)
  });
  await switchRole('supervisor');
  await loadRoster(roster);
  await openTask(roster.tasks[0].name);
  const pane = modal.locator('section').filter({ hasText: '交接超时协调' });
  await pane.getByText('待指定', { exact: true }).waitFor();
  await b('指定临时协调人', modal).click();
  await label('协调生效时刻').fill(local(-2));
  await label('下次核查时刻').fill(local(20));
  const owner = label('临时协调人', true);
  assert.equal(await owner.locator('option[value="P01"]').count(), 0);
  await owner.selectOption('P03');
  await label('临时协调依据').fill('原执行人已到班末，安排在岗丙跟催交接');
  await submitted('保存临时协调安排');
  await openTask(roster.tasks[0].name);
  await pane.getByText('保障员丙', { exact: true }).waitFor();
  assert.match(await modal.locator('.role-list').innerText(), /保障员甲/);
  assert.doesNotMatch(await modal.locator('.role-list').innerText(), /保障员丙|保障员乙/);
  await close();
  await switchRole('crew');
  await openTask(roster.tasks[0].name);
  assert.equal(await b('指定临时协调人', modal).count(), 0);
  await b('确认接手', modal).click();
  await label('交接时刻').fill(local(-1));
  await label('剩余工作预计结束').fill(local(30));
  await submitted('确认接手责任');
  await openTask(roster.tasks[0].name);
  assert.match(await modal.locator('.role-list').innerText(), /保障员乙/);
  assert.equal(await modal.getByRole('heading', { name: '交接超时协调' }).count(), 0);
  await close();
  record(
    '原执行人超出可用时段、现场接手未确，负责人安排覆盖下次核查的在岗人员协调，随后班组正式接手。',
    '临时协调由在岗丙承接，期间正式占用仍属甲；班组不能指定协调人，乙正式接手后现场分工更新且待协调提示消失。'
  );
}
