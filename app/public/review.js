'use strict';

const element = (id) => document.getElementById(id);
const displayTime = (value) => {
  if (!value) return '—';
  const timestamp = new Date(value);
  if (Number.isNaN(timestamp.getTime())) return String(value);
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    dateStyle: 'medium',
    timeStyle: 'medium',
    hour12: false
  }).format(timestamp);
};
function node(tag, text) {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = String(text);
  return el;
}
function status(text, problem = false) {
  const box = element('feedback');
  box.textContent = text;
  box.dataset.state = problem ? 'error' : 'ok';
}
async function request(data) {
  const options = { method: data ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store' };
  if (data) {
    options.headers = { 'Content-Type': 'application/json' };
    options.body = JSON.stringify(data);
  }
  const response = await fetch('/api/review', options);
  let output;
  try {
    output = await response.json();
  } catch {
    throw new Error('服务没有返回核查结果，请确认连接后重新办理');
  }
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      element('tools').hidden = true;
      element('actor').textContent = '需要负责人登录';
    }
    throw new Error(output.error || '核查请求失败');
  }
  return output;
}
async function readFile(id, format) {
  const f = element(id).files[0];
  if (!f)
    throw Error(
      '请选择' +
        (id === 'rosterFile'
          ? '班次资料文件'
          : id === 'reportFile'
            ? '单份结算报告'
            : '已填写的人工清点表')
    );
  if (f.size > 8 * 1024 * 1024) throw Error('单个文件超出8 MiB，请按班次整理后再提交');
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true })
      .decode(await f.arrayBuffer())
      .replace(/^\uFEFF/, '');
  } catch {
    throw Error('无法读取 ' + f.name + '，请检查文件并使用 UTF-8 编码');
  }
  if (format === 'csv') return text;
  try {
    const parsed = JSON.parse(text);
    if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') throw Error();
    return parsed;
  } catch {
    throw Error(f.name + ' 需要包含一个有效的 JSON 对象');
  }
}
function save(name, contents, type) {
  const a = node('a');
  const uri = URL.createObjectURL(new Blob([contents], { type }));
  a.href = uri;
  a.download = name.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_');
  document.body.append(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(uri), 3000);
}

function table(headers, rows) {
  const wrapper = node('div');
  wrapper.className = 'scroller';
  const result = node('table');
  const head = node('thead'),
    header = node('tr');
  for (const name of headers) {
    const th = node('th', name);
    th.scope = 'col';
    header.append(th);
  }
  head.append(header);
  const body = node('tbody');
  for (const row of rows) {
    const tr = node('tr');
    for (const field of row)
      tr.append(node('td', field === null || field === undefined || field === '' ? '—' : field));
    body.append(tr);
  }
  result.append(head, body);
  wrapper.append(result);
  return wrapper;
}
function totals(items) {
  const dl = node('dl');
  dl.className = 'summary';
  for (const [label, value] of items) {
    const group = node('div');
    group.append(node('dt', label), node('dd', value ?? '—'));
    dl.append(group);
  }
  return dl;
}
function drawIntake(result) {
  const box = element('intakeResult');
  box.replaceChildren(node('h3', result.status));
  if (result.structurallyValid) {
    box.append(
      totals([
        ['航段', result.counts.flights],
        ['人员', result.counts.staff],
        ['作业', result.counts.tasks],
        ['岗位名额', result.counts.roleSeats],
        ['缺额', result.counts.missingSeats]
      ])
    );
  }
  if (!result.findings.length) {
    box.append(node('p', '本次预检未发现资料项缺失。'));
    return;
  }
  const controls = node('div');
  controls.className = 'filters';
  const label = node('label', '核查类别');
  const select = node('select');
  select.setAttribute('aria-label', '筛选资料预检结果');
  for (const level of ['全部', '错误', '待核', '提示']) {
    const opt = node('option', level);
    opt.value = level;
    select.append(opt);
  }
  controls.append(label, select);
  const holder = node('div');
  function show() {
    const list = result.findings.filter((f) => select.value === '全部' || f.level === select.value);
    holder.replaceChildren(
      node('p', '当前 ' + list.length + ' 条，共 ' + result.findings.length + ' 条。')
    );
    if (list.length)
      holder.append(
        table(
          ['状态', '资料项', '对象', '核查原因', '负责岗位'],
          list.map((f) => [f.level, f.category, f.objectId, f.detail, f.owner])
        )
      );
  }
  select.addEventListener('change', show);
  box.append(controls, holder);
  show();
}

const ledgerTotals = [
  ['tasks', '作业数'],
  ['done', '已完工'],
  ['cancelled', '已取消'],
  ['open', '尚未结束'],
  ['participantCount', '正式参与人次'],
  ['actualParticipantCount', '现场参与人次'],
  ['gaps', '未补名额']
];
function drawLedger(result) {
  const box = element('ledgerResult');
  box.replaceChildren(
    node('h3', result.matched ? '逐项核对一致' : '发现 ' + result.differences.length + ' 处差异')
  );
  box.append(
    node(
      'p',
      (result.scopeShiftId || '本班') +
        ' · ' +
        result.reportId +
        ' · 截止 ' +
        displayTime(result.asOf)
    )
  );
  box.append(
    table(
      ['核账项目', '软件明细合计', '人工清点合计'],
      ledgerTotals.map(([field, label]) => [label, result.software[field], result.manual[field]])
    )
  );
  if (!result.differences.length) return;
  box.append(node('h3', '差异明细'));
  box.append(
    table(
      ['作业', '差异项', '人工或明细复算', '软件记录'],
      result.differences.map((d) => [
        d.taskId || '整班汇总',
        d.field,
        Object.hasOwn(d, 'manual') ? d.manual : d.rows,
        d.software
      ])
    )
  );
}

const checks = {
  intake: { generation: 0, result: null, download: 'downloadCheck', container: 'intakeResult' },
  ledger: { generation: 0, result: null, download: 'downloadResult', container: 'ledgerResult' }
};
function clear(mode) {
  const item = checks[mode];
  item.generation++;
  item.result = null;
  element(item.download).disabled = true;
  element(item.container).replaceChildren();
}
async function act(mode, fn) {
  clear(mode);
  const generation = checks[mode].generation;
  const current = () => generation === checks[mode].generation;
  status('正在核查所选资料。');
  try {
    await fn(current);
  } catch (error) {
    if (current()) status(error.message || '核查未完成，请重试。', true);
  }
}
function retain(mode, result) {
  checks[mode].result = result;
  element(checks[mode].download).disabled = false;
}
function download(mode) {
  const result = checks[mode].result;
  if (!result) return;
  const name = mode === 'intake' ? '班次资料预检' : (result.reportId || '班次') + '-人工核账';
  save(name + '.json', JSON.stringify(result, null, 2) + '\n', 'application/json;charset=utf-8');
}
async function source() {
  if (element('sourceUpload').checked) return { document: await readFile('reportFile', 'json') };
  const id = element('frozenId').value;
  if (!id) throw Error('当前没有选定的冻结结算，可选择从文件读取单份结算');
  return { frozenId: id };
}
function setSource() {
  clear('ledger');
  const upload = element('sourceUpload').checked;
  element('fileBox').hidden = !upload;
  element('frozenBox').hidden = upload;
}
let refreshCount = 0;
async function refresh() {
  const token = ++refreshCount;
  const previous = element('frozenId').value;
  clear('ledger');
  try {
    const data = await request();
    if (token !== refreshCount) return;
    const select = element('frozenId');
    select.replaceChildren();
    const none = node(
      'option',
      data.reports.length ? '请选择要核对的结算' : '本库暂无冻结结算，可从文件读取'
    );
    none.value = '';
    select.append(none);
    for (const report of data.reports) {
      const opt = node(
        'option',
        (report.scopeShiftId || '本班') +
          ' · ' +
          displayTime(report.asOf) +
          ' · ' +
          report.id +
          '（' +
          report.rowCount +
          '项）' +
          (report.hasParticipantCounts ? '' : ' · 旧口径')
      );
      opt.value = report.id;
      select.append(opt);
    }
    if (data.reports.some((r) => r.id === previous)) select.value = previous;
    else if (data.reports.length === 1) select.value = data.reports[0].id;
    element('actor').textContent = '负责人 · ' + data.actor;
    element('tools').hidden = false;
    status('已载入 ' + data.reports.length + ' 份冻结结算。');
  } catch (error) {
    if (token === refreshCount) status(error.message, true);
  }
}

element('rosterFile').addEventListener('change', () => {
  clear('intake');
  status('已更换班次资料，请重新预检。');
});
for (const id of ['frozenId', 'reportFile', 'manualFile'])
  element(id).addEventListener('change', () => {
    clear('ledger');
    status('核账资料已更换，请重新比对。');
  });
for (const id of ['sourceUpload', 'sourceFrozen'])
  element(id).addEventListener('change', () => {
    setSource();
    status('结算来源已更换。');
  });
element('reload').addEventListener('click', refresh);
element('downloadCheck').addEventListener('click', () => download('intake'));
element('downloadResult').addEventListener('click', () => download('ledger'));
element('intakeForm').addEventListener('submit', (event) => {
  event.preventDefault();
  act('intake', async (current) => {
    const payload = await readFile('rosterFile', 'json');
    const { result } = await request({ action: 'readiness', document: payload });
    if (!current()) return;
    drawIntake(result);
    retain('intake', result);
    status('资料预检完成：' + result.status + '。');
  });
});
element('getTemplate').addEventListener('click', () => {
  act('ledger', async (current) => {
    const output = await request({ action: 'template', source: await source() });
    if (!current()) return;
    save(output.reportId + '-人工清点空表.csv', output.csv, 'text/csv;charset=utf-8');
    status('已生成该份结算的人工清点空表。');
  });
});
element('compareManual').addEventListener('click', () => {
  act('ledger', async (current) => {
    const selected = await source();
    const manual = await readFile('manualFile', 'csv');
    const { result } = await request({ action: 'compare', source: selected, manual });
    if (!current()) return;
    drawLedger(result);
    retain('ledger', result);
    status(
      result.matched
        ? '人工清点与冻结结算核对一致。'
        : '人工清点与冻结结算有 ' + result.differences.length + ' 处差异。'
    );
  });
});
refresh();
