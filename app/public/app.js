'use strict';
const main = document.querySelector('#main');
const dialog = document.querySelector('#dialog');
const dialogBody = document.querySelector('#dialog-body');
const statusNames = {
  planned: '待开工',
  running: '执行中',
  paused: '已暂停',
  closing: '撤销收尾中',
  done: '已完成',
  cancelled: '已撤销'
};
const roleNames = {
  supervisor: '值班负责人',
  dispatcher: '调度员',
  crew: '现场班组',
  viewer: '核验员'
};
const actionNames = {
  assign: '确认派工',
  unassign: '撤回人员',
  progress: '作业反馈',
  cancel: '撤销作业',
  changeFlight: '航班变更',
  absence: '登记缺勤',
  return: '登记返岗',
  offerHandover: '提出交接',
  acceptHandover: '确认接手',
  upsertFlight: '登记航班',
  addTask: '登记作业',
  import: '导入班次'
};
const progressNames = {
  ack: '知悉分工',
  arrive: '到场',
  start: '开工',
  pause: '暂停',
  resume: '恢复',
  finish: '完工',
  release: '收尾完成'
};
Object.assign(progressNames, { depart: '出发', locate: '核实在途位置' });
Object.assign(actionNames, {
  closeShift: '班次结算',
  correctProgress: '更正实绩',
  review: '重核分工',
  initialize: '建立初始班次'
});
Object.assign(actionNames, { reviseTask: '调整作业条件', confirmPrerequisite: '确认外部前序' });
Object.assign(actionNames, {
  registerNotice: '登记待核通知',
  claimNotice: '认领通知',
  resolveNotice: '通知销项',
  reviseStaff: '调整人员条件',
  cancelFlight: '撤销本航段后续保障',
  coordinateHandover: '指定临时协调人',
  confirmWorkSite: '确认继续原位',
  reviewGap: '登记缺额回查',
  relocateTask: '在办迁位',
  setTaskShift: '登记归属班次'
});
const state = {
  actor: null,
  view: null,
  version: 0,
  page: 'tasks',
  filters: { q: '', status: 'all', day: 'all' },
  audit: [],
  stale: false,
  pending: null,
  loading: false
};
const zone = 'Asia/Shanghai';
const clock = new Intl.DateTimeFormat('zh-CN', {
  timeZone: zone,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit'
});
const terminal = (t) => ['done', 'cancelled'].includes(t.status);
const manager = () => ['supervisor', 'dispatcher'].includes(state.actor?.role);
const supervisor = () => state.actor?.role === 'supervisor';
const sum = (obj) => Object.values(obj || {}).reduce((a, b) => a + (Number(b) || 0), 0);
const taskBy = (id) => (state.view?.tasks || []).find((x) => x.id === id);
const staffBy = (id) => (state.view?.staff || []).find((x) => x.id === id);
const flightBy = (id) => (state.view?.flights || []).find((x) => x.id === id);
const staffName = (id) => staffBy(id)?.name || id || '未指定';
const flightName = (id) => flightBy(id)?.number || id || '待核';
const flightIds = (t) => [t.flightId, ...(t.linkedFlightIds || [])];
const dirName = (dir) => ({ arrival: '进港', departure: '离港' })[dir] || dir || '待核';
const errText = (e) => e?.message || '操作未完成，请核对当前分工。';
let noticeTimer;
function el(tag, classes = '', ...children) {
  const node = document.createElement(tag);
  if (classes) node.className = classes;
  for (const item of children.flat())
    if (item !== null && item !== undefined)
      node.append(item instanceof Node ? item : document.createTextNode(String(item)));
  return node;
}
function btn(label, onClick, classes = '') {
  const node = el('button', classes, label);
  node.type = 'button';
  node.addEventListener('click', onClick);
  return node;
}
function silence(text, warn = false) {
  clearTimeout(noticeTimer);
  const box = document.querySelector('#message');
  box.textContent = text;
  box.className = warn ? 'warn' : '';
  box.hidden = !text;
  if (text)
    noticeTimer = setTimeout(
      () => {
        box.hidden = true;
      },
      warn ? 10500 : 4700
    );
}
function timeParts(value) {
  if (!value) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  return Object.fromEntries(clock.formatToParts(date).map((x) => [x.type, x.value]));
}
function localTime(value) {
  const p = timeParts(value);
  return p ? p.year + '-' + p.month + '-' + p.day + 'T' + p.hour + ':' + p.minute : '';
}
function timeText(v) {
  const t = localTime(v);
  return t ? t.slice(5).replace('T', ' ') : '待核';
}
function description(detail) {
  if (typeof detail !== 'string') return detail ? JSON.stringify(detail) : '—';
  const labels = {
    ...progressNames,
    actualStart: '实际开工',
    actualEnd: '实际结束',
    end: '预计结束',
    start: '预计开始',
    owner: '跟办责任',
    earliestStart: '最早开工',
    latestEnd: '最晚完成',
    latestArrival: '最晚到位',
    dependsOn: '前序作业',
    externalPrerequisites: '外部前序'
  };
  return detail
    .replace(
      /现场反馈 (ack|depart|locate|arrive|start|pause|resume|finish|release)\b/g,
      (_, a) => '登记' + progressNames[a]
    )
    .replace(
      /\b(actualStart|actualEnd|end|start|owner|earliestStart|latestEnd|latestArrival|dependsOn|externalPrerequisites)\b/g,
      (a) => labels[a]
    );
}
function range(a, b) {
  const x = localTime(a),
    y = localTime(b);
  if (!x || !y) return '待核';
  return timeText(a) + ' – ' + (x.slice(0, 10) === y.slice(0, 10) ? y.slice(11) : timeText(b));
}
function iso(local) {
  return local ? local + ':00+08:00' : null;
}
function nowLocal() {
  return localTime(new Date().toISOString());
}
function nextMinute() {
  return localTime(new Date(Math.ceil(Date.now() / 60000) * 60000).toISOString());
}
function badge(text, tone = '') {
  return el('span', 'badge ' + tone, text);
}
function panel(title, body, extra = null) {
  return el('section', 'panel', el('div', 'panel-head', el('h2', '', title), extra), body);
}
function table(heads, rows, empty = '本班暂无符合条件的记录。') {
  if (!rows.length) return el('p', 'empty', empty);
  const t = el('table');
  t.append(
    el(
      'thead',
      '',
      el(
        'tr',
        '',
        heads.map((h) => el('th', '', h))
      )
    )
  );
  const b = el('tbody');
  for (const row of rows)
    b.append(
      el(
        'tr',
        '',
        row.map((c) => el('td', '', c))
      )
    );
  t.append(b);
  return el('div', 'scroll', t);
}
function actions(...nodes) {
  return el('div', 'actions', nodes.filter(Boolean));
}
function opSelect(text, opts, selected) {
  const select = el('select');
  select.setAttribute('aria-label', text);
  for (const opt of opts) {
    const o = el('option', '', opt[1]);
    o.value = opt[0];
    select.append(o);
  }
  if (selected !== undefined) select.value = selected;
  return select;
}
function field(label, node, help = '') {
  return el('label', '', label, node, help ? el('small', '', help) : null);
}
function input(kind = 'text', val = '', required = true) {
  const n = el('input');
  n.type = kind;
  n.value = val || '';
  n.required = required;
  return n;
}
function area() {
  const n = el('textarea');
  n.rows = 2;
  n.required = true;
  n.maxLength = 480;
  return n;
}
function showDialog(title, ...nodes) {
  document.querySelector('#dialog-title').textContent = title;
  dialogBody.replaceChildren(...nodes);
  if (!dialog.open) dialog.showModal();
}
function closeDialog() {
  if (dialog.open) dialog.close();
}
document.querySelector('#dialog-close').addEventListener('click', closeDialog);
function dialogForm(title, lead, fields, toCommand, buttonText = '确认提交', callback = null) {
  const version = state.version,
    form = el('form', 'form');
  const failure = el('div', 'form-error');
  failure.hidden = true;
  failure.setAttribute('role', 'alert');
  const submit = el('button', 'primary', buttonText);
  submit.type = 'submit';
  if (lead) form.append(el('p', 'help', lead));
  form.append(
    ...fields,
    failure,
    el(
      'div',
      'form-actions',
      btn('返回', () => (callback ? callback() : closeDialog())),
      submit
    )
  );
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (submit.disabled) return;
    submit.disabled = true;
    failure.hidden = true;
    try {
      const payload = await toCommand();
      await write('/api/commands', { command: payload }, version);
    } catch (e) {
      failure.textContent = errText(e);
      failure.hidden = false;
      if (!dialog.open) silence(errText(e), true);
    } finally {
      submit.disabled = false;
    }
  });
  showDialog(title, form);
}
async function api(path, body) {
  let response;
  try {
    response = await fetch(path, {
      method: body === undefined ? 'GET' : 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
  } catch {
    const e = new Error('无法取得服务响应，请确认运行服务后核对最新状态。');
    e.network = true;
    throw e;
  }
  let result;
  try {
    result = await response.json();
  } catch {
    const e = new Error('服务未返回有效结果，请核对最新分工。');
    e.network = true;
    throw e;
  }
  if (!response.ok) {
    const e = new Error(typeof result.error === 'string' ? result.error : '请求未完成。');
    e.status = response.status;
    e.code = result.code;
    throw e;
  }
  return result;
}
function loginShell(message = '') {
  state.actor = null;
  state.view = null;
  state.pending = null;
  state.stale = false;
  state.audit = [];
  state.page = 'tasks';
  state.filters = { q: '', status: 'all', day: 'all' };
  closeDialog();
  renderHeader();
  const user = input('text'),
    pw = input('password');
  user.autocomplete = 'username';
  pw.autocomplete = 'current-password';
  const fail = el('div', 'form-error', message);
  fail.hidden = !message;
  fail.setAttribute('role', 'alert');
  const login = el('button', 'primary', '进入工作台');
  login.type = 'submit';
  const form = el('form', 'form', field('账号', user), field('口令', pw), fail, login);
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (login.disabled) return;
    login.disabled = true;
    fail.hidden = true;
    try {
      await api('/api/login', { username: user.value.trim(), password: pw.value });
      pw.value = '';
      await refresh(false);
    } catch (e) {
      fail.textContent = errText(e);
      fail.hidden = false;
    } finally {
      login.disabled = false;
    }
  });
  const box = el(
    'section',
    'login',
    el('h1', '', '值班登录'),
    el('p', 'subtitle', '使用值班账号查看当班分工与保障进度。'),
    form
  );
  main.replaceChildren(el('div', 'login-wrap', box));
  user.focus();
}
function renderHeader() {
  const nav = document.querySelector('#nav'),
    account = document.querySelector('#account');
  nav.replaceChildren();
  account.replaceChildren();
  if (!state.actor) return;
  const pages = [
    ['tasks', '作业台'],
    ['people', '人员班组'],
    ['flights', '航班计划']
  ];
  if (state.actor.role !== 'crew') pages.push(['history', '操作记录']);
  for (const [id, name] of pages) {
    const button = btn(name, () => go(id));
    if (id === state.page) button.setAttribute('aria-current', 'page');
    nav.append(button);
  }
  if (supervisor()) {
    const reviewLink = el('a', 'review-nav', '资料与核账');
    reviewLink.href = '/review.html';
    nav.append(reviewLink);
  }
  account.append(
    el('span', '', roleNames[state.actor.role] || state.actor.role, ' · ', state.actor.id),
    btn('退出', async () => {
      try {
        await api('/api/logout', {});
        loginShell();
      } catch (e) {
        if (e.status === 401) loginShell();
        else silence(errText(e), true);
      }
    })
  );
}
async function refresh(showNotice = true) {
  if (state.loading) return false;
  state.loading = true;
  try {
    const r = await api('/api/state');
    state.actor = r.actor;
    state.view = r.view;
    state.version = r.version;
    state.stale = false;
    if (state.page === 'history') state.audit = (await api('/api/audit?limit=100')).entries || [];
    render();
    if (showNotice) silence('已取得最新分工。');
    return true;
  } catch (e) {
    if (e.status === 401) {
      loginShell(state.actor ? '登录已过期，请重新登录。' : '');
      return false;
    }
    state.stale = true;
    if (state.actor && state.view) {
      render();
      silence(errText(e), true);
    } else {
      loginShell(errText(e));
    }
    return false;
  } finally {
    state.loading = false;
  }
}
async function go(id) {
  if (!state.actor) return;
  closeDialog();
  state.page = id;
  render();
  if (id === 'history') await refresh(false);
}
function requestId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return [...bytes].map((v) => v.toString(16).padStart(2, '0')).join('');
}
async function write(path, body, version) {
  if (state.pending) throw new Error('上一次提交的结果待核，请先重试或核对。');
  if (state.stale || version !== state.version) {
    closeDialog();
    await refresh(false);
    throw new Error('分工已有变化，请查看最新结果并重新确认。');
  }
  const req = { path, body: { id: requestId(), version, ...body } };
  await sendWrite(req);
}
async function sendWrite(req) {
  try {
    await api(req.path, req.body);
  } catch (e) {
    if (e.status === 401) {
      loginShell('登录已过期，请重新登录。');
      throw e;
    }
    if (e.status === 409) {
      state.pending = null;
      closeDialog();
      await refresh(false);
      throw new Error('分工已更新，本次未按旧安排覆盖。请核对当前分工后重新决定。');
    }
    if (e.network) {
      state.pending = req;
      closeDialog();
      render();
      throw new Error('提交结果尚未确认。请使用“重试原提交”核对同一次操作。');
    }
    state.pending = null;
    throw e;
  }
  state.pending = null;
  closeDialog();
  const ok = await refresh(false);
  silence(ok ? '操作已受理，已显示最新分工。' : '操作已受理，请刷新以核对最新分工。', !ok);
}
function noticeBox() {
  if (state.pending)
    return el(
      'div',
      'notice warn',
      el(
        'div',
        'row-between',
        '上次提交的结果待核。重试会使用同一操作编号。',
        btn('重试原提交', async (ev) => {
          const b = ev.currentTarget;
          if (b.disabled) return;
          b.disabled = true;
          try {
            await sendWrite(state.pending);
          } catch (e) {
            silence(errText(e), true);
          } finally {
            b.disabled = false;
          }
        })
      )
    );
  if (state.stale)
    return el('div', 'notice warn', '当前显示上次成功取得的分工。请刷新后再提交操作。');
  return null;
}
function title(h, s, opts) {
  return el(
    'div',
    'page-title',
    el('div', '', el('h1', '', h), el('p', 'subtitle', s)),
    actions(...opts)
  );
}
function render() {
  if (!state.actor || !state.view) return;
  renderHeader();
  const n = noticeBox();
  main.replaceChildren(
    ...[
      n,
      ...(
        { tasks: workbench, people: peoplePage, flights: flightsPage, history: historyPage }[
          state.page
        ] || workbench
      )()
    ].filter(Boolean)
  );
}
function workbench() {
  const tasks = state.view.tasks || [],
    stats = state.view.summary || {};
  const metric = (label, n, cls = '') =>
    el('div', 'metric ' + cls, el('span', '', label), el('strong', '', n));
  const metrics = el(
    'div',
    'metrics',
    metric('需保障作业', stats.total ?? tasks.length),
    metric(
      '执行中／暂停／收尾',
      tasks.filter((t) => ['running', 'paused', 'closing'].includes(t.status)).length
    ),
    metric('已完成作业', stats.done ?? tasks.filter((t) => t.status === 'done').length),
    metric('待补人员名额', stats.gaps ?? 0, 'attn')
  );
  const filterBox = el('div', 'filters');
  const search = input('search', state.filters.q, false);
  search.placeholder = '航班、作业、机位或人员';
  search.setAttribute('aria-label', '搜索作业');
  const days = [...new Set((state.view.flights || []).map((f) => f.date).filter(Boolean))].sort();
  if (state.filters.day !== 'all' && !days.includes(state.filters.day)) state.filters.day = 'all';
  const date = opSelect(
    '运行日',
    [['all', '全部运行日'], ...days.map((x) => [x, x])],
    state.filters.day
  );
  const st = opSelect(
    '作业筛选',
    [
      ['all', '全部作业'],
      ['gap', '仍缺人员'],
      ['contact', '到期回查'],
      ['review', '条件待核'],
      ['planned', '待开工'],
      ['running', '执行中'],
      ['paused', '已暂停'],
      ['closing', '撤销收尾中'],
      ['done', '已完成'],
      ['cancelled', '已撤销']
    ],
    state.filters.status
  );
  const scopes = wfScopeOptions();
  const scope = opSelect(
    '班次范围',
    [['', '全部班次'], ...scopes.map((s) => [s, s])],
    scopes.includes(state.filters.scope) ? state.filters.scope : ''
  );
  const flight = opSelect(
    '航段范围',
    [
      ['', '全部航段'],
      ...(state.view.flights || []).map((f) => [
        f.id,
        f.number + ' · ' + f.date + ' · ' + dirName(f.direction) + ' · ' + f.id
      ])
    ],
    flightBy(state.filters.flightId) ? state.filters.flightId : ''
  );
  const wrap = el('div');
  function update() {
    state.filters = {
      q: search.value,
      status: st.value,
      day: date.value,
      scope: scope.value,
      flightId: flight.value
    };
    const q = search.value.trim().toLowerCase();
    const filtered = tasks
      .filter((t) => {
        const ids = flightIds(t),
          flights = ids.map(flightBy).filter(Boolean);
        if (flight.value && !ids.includes(flight.value)) return false;
        if (date.value !== 'all' && !flights.some((f) => f.date === date.value)) return false;
        if (scope.value && scope.value !== (t.scopeShiftId || '本班')) return false;
        if (st.value === 'contact') {
          if (!(t.gapFollowups || []).some((x) => x.missing > 0 && x.status === 'due'))
            return false;
        } else if (st.value === 'gap') {
          if (sum(t.gaps) === 0 || terminal(t)) return false;
        } else if (st.value === 'review') {
          if (!t.warnings?.length || terminal(t)) return false;
        } else if (st.value !== 'all' && t.status !== st.value) return false;
        return [
          t.id,
          t.name,
          t.stand,
          ...ids,
          ...flights.map((f) => f.number),
          ...(t.assignments || []).map((a) => staffName(a.staffId))
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
          .includes(q);
      })
      .sort(
        (a, b) =>
          (a.start ? Date.parse(a.start) : Infinity) - (b.start ? Date.parse(b.start) : Infinity) ||
          a.id.localeCompare(b.id)
      );
    wrap.replaceChildren(
      table(
        ['航班／方向', '保障作业', '机位', '作业时段', '进度', '缺额', '操作'],
        filtered.map((t) => [
          el(
            'div',
            '',
            el('strong', '', flightIds(t).map(flightName).join('／')),
            el('div', 'help', dirName(flightBy(t.flightId)?.direction))
          ),
          el(
            'div',
            '',
            el('span', 'strong', t.name),
            t.warnings?.length ? el('div', 'help', t.warnings.join('、')) : null
          ),
          t.stand || '待核',
          el('span', 'nowrap', range(t.start, t.end)),
          badge(statusNames[t.status] || t.status, terminal(t) ? 'dim' : ''),
          sum(t.gaps) > 0 && !terminal(t) ? badge('缺 ' + sum(t.gaps) + ' 人', 'warn') : '—',
          btn('查看作业', () => taskDetail(t.id), 'link')
        ]),
        '未找到匹配作业。请检查筛选条件，或由值班负责人导入班次。'
      )
    );
  }
  for (const n of [search, st, date, scope, flight])
    n.addEventListener(n === search ? 'input' : 'change', update);
  filterBox.append(
    field('运行日', date),
    field('班次范围', scope),
    field('航段范围', flight),
    field('进度与缺额', st)
  );
  const f = field('搜索', search);
  f.className = 'search';
  filterBox.append(f);
  update();
  return [
    title('班次作业台', '按航班核对作业、人员缺口与现场进度。', [
      btn('刷新', () => refresh()),
      supervisor() ? btn('导入班次', importForm) : null,
      manager() ? btn('新增作业', taskForm, 'primary') : null
    ]),
    metrics,
    panel('当班作业', el('div', '', filterBox, wrap))
  ];
}
function peoplePage() {
  let rows = (state.view.staff || []).map((s) => [
    el('span', 'strong', s.name),
    s.id,
    s.team || '未分组',
    s.stand || '待核',
    range(s.availableFrom, s.availableTo),
    (s.skills || []).map((x) => x.role).join('、') || '待核',
    btn('查看人员', () => personDetail(s), 'link')
  ]);
  return [
    title('人员班组', '核对可用时段、岗位资格与已派作业。', [btn('刷新', () => refresh())]),
    panel(
      '当班名册',
      table(['姓名', '人员代号', '班组', '起点机位', '可用时段', '岗位', '操作'], rows)
    )
  ];
}
function flightsPage() {
  const rows = (state.view.flights || []).map((f) => {
    const actionsCell = actions(
      btn(
        '查看作业',
        () => {
          state.filters = { q: '', status: 'all', day: f.date, flightId: f.id };
          go('tasks');
        },
        'link'
      )
    );
    const newWork =
      f.cancellation &&
      state.view.tasks.some(
        (t) => flightIds(t).includes(f.id) && !terminal(t) && !wfCancellationIncludes(f, t.id)
      );
    if (manager() && (!f.cancellation || newWork)) {
      actionsCell.append(
        btn('变更', () => flightChange(f), 'small'),
        btn('撤销本航段后续保障', () => wfFlightCancel(f), 'small')
      );
    }
    const status = f.cancellation
      ? el(
          'div',
          '',
          badge(newWork ? '已有撤销决定，另有新增事项' : '后续保障已撤销', 'warn'),
          el('p', 'help', timeText(f.cancellation.at) + '　' + f.cancellation.reason)
        )
      : '有效';
    return [
      el(
        'div',
        '',
        el('strong', '', f.number),
        el('p', 'help', f.id + (f.leg ? ' · ' + f.leg : ''))
      ),
      f.date,
      dirName(f.direction),
      f.stand || '待核',
      timeText(f.scheduledAt),
      state.view.tasks.filter((t) => flightIds(t).includes(f.id)).length,
      status,
      actionsCell
    ];
  });
  return [
    title('航班计划', '按运行日、进出港方向和机位核对保障范围。', [
      btn('刷新', () => refresh()),
      manager() ? btn('登记航班', flightForm, 'primary') : null
    ]),
    panel(
      '航班清单',
      table(['航班', '运行日', '方向', '当前机位', '预计时刻', '作业数', '保障状态', '操作'], rows)
    ),
    ...(state.actor.role === 'crew' ? [] : [wfNoticeList()])
  ];
}
function historyPage() {
  const aud = (state.audit || []).map((a) => [
    timeText(a.at),
    a.actor || '—',
    roleNames[a.role] || a.role || '—',
    actionNames[a.type] || a.type || '—',
    a.version == null ? '—' : btn('查看版本 ' + a.version, () => showVersion(a.version), 'link')
  ]);
  const hist = [...(state.view.history || [])]
    .reverse()
    .map((h) => [
      timeText(h.at),
      actionNames[h.type] || h.type || '—',
      h.taskId || h.flightId || h.staffId || '—',
      h.actor || '—',
      description(h.detail)
    ]);
  const reports = [...(state.view.reports || [])]
    .reverse()
    .map((r) => [
      r.id,
      r.scopeShiftId || '原始批次',
      timeText(r.asOf),
      r.actor,
      r.summary?.total ?? 0,
      r.summary?.participantCount ?? '未统计',
      r.summary?.gaps ?? 0,
      btn('查看结算', () => reportDetail(r), 'link')
    ]);
  return [
    title('操作记录', '对照业务变化、班次结算与受理记录。时间按北京时间显示。', [
      btn('刷新', () => refresh()),
      manager() ? btn('班次结算', settleForm, 'primary') : null
    ]),
    panel(
      '已存班次结算',
      table(
        ['结算标识', '所属班次', '截止时刻', '经办账号', '作业数', '参与人次', '缺额', '操作'],
        reports,
        '本班尚无已保存的结算。'
      )
    ),
    panel('业务变化', table(['发生时刻', '事项', '对象', '操作人', '说明'], hist)),
    panel('最近受理记录', table(['受理时刻', '账号', '岗位', '动作', '当时分工'], aud))
  ];
}
function settleForm() {
  const identifier = input(),
    at = input('datetime-local', nextMinute());
  const options = wfScopeOptions();
  const scope = opSelect('核账班次', [
    ...(options.length === 1 ? [] : [['', '请选择班次']]),
    ...options.map((x) => [x, x])
  ]);
  scope.required = true;
  dialogForm(
    '班次结算',
    '仅统计所选班次。结算标识用于区分初核和后续复核。',
    [
      field('核账班次', scope),
      field('班次结算标识', identifier),
      field('结算截止（北京时间）', at)
    ],
    () => ({
      type: 'closeShift',
      shiftId: identifier.value.trim(),
      scopeShiftId: scope.value,
      at: iso(at.value)
    }),
    '保存班次结算'
  );
}
function reportDetail(r) {
  wfReportDetail(r);
}
function handoverNotes(offer) {
  return el(
    'dl',
    'handover-notes',
    el('dt', '', '已做工作'),
    el('dd', '', offer.completedWork || '未填写'),
    el('dt', '', '剩余工作'),
    el('dd', '', offer.remainingWork || '未填写')
  );
}
async function showVersion(v) {
  try {
    const r = await api('/api/state?version=' + encodeURIComponent(v));
    const names = new Map((r.view.staff || []).map((p) => [p.id, p.name]));
    const lines = (r.view.tasks || []).map((t) => [
      t.id,
      t.name,
      t.stand || '待核',
      range(t.start, t.end),
      statusNames[t.status] || t.status,
      (t.assignments || [])
        .map((a) => a.role + '／' + (names.get(a.staffId) || a.staffId))
        .join('、') || '待补',
      sum(t.gaps)
    ]);
    showDialog(
      '历史分工 · 版本 ' + r.version,
      el('p', 'help', '本页显示该次受理后的分工。关闭后返回当前值班记录。'),
      table(['代号', '作业', '机位', '计划时段', '进度', '分工', '缺额'], lines)
    );
  } catch (e) {
    if (e.status === 401) loginShell('登录已过期，请重新登录。');
    else silence(errText(e), true);
  }
}
function grid(values) {
  return el(
    'div',
    'detail-grid',
    values.map(([key, value]) =>
      el('div', '', el('small', '', key), el('strong', '', value ?? '—'))
    )
  );
}
function taskDetail(id) {
  const t = taskBy(id);
  if (!t) {
    closeDialog();
    silence('此作业已不在当前可见范围。', true);
    return;
  }
  const f = flightBy(t.flightId) || {};
  const header = grid([
    ['航班', flightName(t.flightId) + ' · ' + dirName(f.direction)],
    ['机位', t.stand || '待核'],
    ['运行日', f.date || '待核'],
    ['计划时段', range(t.start, t.end)],
    ['当前进度', statusNames[t.status] || t.status],
    ['协调责任', t.owner || '待确认'],
    ['归属班次', t.scopeShiftId || '本班']
  ]);
  const roleRows = Object.entries(t.needs || {}).map(([role, need]) => {
    const assigned = (t.assignments || []).filter((a) => a.role === role);
    const missing = Number(t.gaps?.[role]) || 0;
    const items = assigned.map((a) =>
      el(
        'span',
        '',
        staffName(a.staffId) + (a.arrivedAt ? '（已到场）' : a.ackAt ? '（已知悉）' : '')
      )
    );
    const labels = items.map((a, i) => (i ? el('span', '', '、', a) : a));
    const row = el(
      'div',
      'role-row',
      el(
        'div',
        'row-between',
        el('strong', '', role + ' · 需 ' + need + ' 人'),
        badge(
          terminal(t) ? '已结项' : missing ? '缺 ' + missing + ' 人' : '名额已落实',
          terminal(t) ? 'dim' : missing ? 'warn' : ''
        )
      ),
      el('div', 'help', '当前分工　', labels.length ? labels : '尚未确认人员')
    );
    if (manager() && t.status === 'planned') {
      const tools = actions();
      if (missing > 0) tools.append(btn('选择人选', () => assignForm(t, role), 'small'));
      for (const a of assigned) {
        tools.append(
          btn('替换 ' + staffName(a.staffId), () => assignForm(t, role, a.staffId), 'small'),
          btn('撤回 ' + staffName(a.staffId), () => removeForm(t, role, a.staffId), 'small')
        );
      }
      if (tools.childNodes.length) row.append(tools);
    }
    return row;
  });
  const nodes = [header, el('h3', '', '岗位分工'), el('div', 'role-list', roleRows)];
  const review = wfGapFollowups(t),
    moves = wfMoves(t);
  if (t.handoverEscalation) nodes.push(wfHandoverEscalation(t));
  if (review) nodes.push(review);
  if (moves) nodes.push(moves);
  if (t.linkedFlightIds?.length)
    nodes.push(el('p', 'help', '共用作业关联航段　', t.linkedFlightIds.map(flightName).join('、')));
  const dep = (t.dependsOn || []).map((key) => taskBy(key)).filter(Boolean);
  if (dep.length)
    nodes.push(
      el(
        'p',
        'help',
        '前序作业　',
        dep.map((x) => x.name + '（' + (statusNames[x.status] || x.status) + '）').join('、')
      )
    );
  nodes.push(
    grid([
      ['允许最早开工', timeText(t.earliestStart)],
      ['最晚到位', wfLimitsText(t, 'latestArrival', 'arrival')],
      ['最晚完成', wfLimitsText(t, 'latestEnd', 'completion')]
    ])
  );
  if (t.externalPrerequisites?.length)
    nodes.push(
      el('h3', '', '外部前序'),
      table(
        ['事项', '责任方', '预计完成', '实际完成'],
        t.externalPrerequisites.map((p) => [
          p.name,
          p.owner,
          timeText(p.expectedAt),
          p.confirmedAt
            ? timeText(p.confirmedAt)
            : manager() && !terminal(t)
              ? btn('确认完成', () => prerequisiteForm(t, p), 'small')
              : '待确认'
        ])
      )
    );
  if (t.actualStart || t.actualEnd)
    nodes.push(
      grid([
        ['实际开工', timeText(t.actualStart)],
        ['实际结束', t.actualEnd ? timeText(t.actualEnd) : '进行中'],
        ['现场分工', t.assignments.map((a) => staffName(a.staffId)).join('、') || '待核']
      ])
    );
  const ops = actions();
  const hasMovement = state.view.staff.some((p) => p.movement?.taskId === t.id);
  if ((!terminal(t) || hasMovement) && (manager() || state.actor?.role === 'crew'))
    ops.append(btn('现场反馈', () => progressForm(t), 'primary'));
  if (t.status === 'planned' && manager()) ops.append(btn('调整作业条件', () => reviseForm(t)));
  if (!terminal(t) && manager()) ops.append(btn('登记归属班次', () => wfShiftForm(t)));
  if (['running', 'paused', 'closing'].includes(t.status) && manager())
    ops.append(btn('登记在办迁位', () => wfMoveForm(t)));
  if (t.pendingSiteChange) {
    nodes.push(
      el(
        'p',
        'notice warn',
        '航班机位已调整。原作业地点 ' +
          t.pendingSiteChange.fromStand +
          '，通知机位 ' +
          (t.pendingSiteChange.toStand || '待核') +
          '。请核实余项办理地点。'
      )
    );
    if (manager()) ops.append(btn('确认继续原位', () => wfStayForm(t)));
  }
  if (t.siteDecisions?.length)
    nodes.push(
      table(
        ['原位继续', '决定时刻', '经办', '核实依据'],
        t.siteDecisions.map((x) => [x.stand, timeText(x.at), x.actor, x.reason])
      )
    );
  if (
    manager() &&
    ((t.status === 'planned' && sum(t.gaps) > 0) ||
      ['running', 'paused', 'closing'].includes(t.status))
  )
    ops.append(btn('提出交接', () => handoverForm(t, false)));
  const pending = ['gap', 'execution'].filter((k) => wfCanAccept(t, k));
  if (!terminal(t) && pending.length && (manager() || state.actor?.role === 'crew'))
    ops.append(btn('确认接手', () => handoverForm(t, true)));
  if (!terminal(t) && manager() && t.status !== 'closing')
    ops.append(btn('撤销作业', () => cancelForm(t), 'danger'));
  if (supervisor() && (t.actualStart || t.actualEnd))
    ops.append(btn('更正实绩', () => correctForm(t)));
  if (ops.childNodes.length) nodes.push(el('h3', '', '作业处置'), ops);
  if (t.exceptions?.length)
    nodes.push(
      el('h3', '', '分工重核'),
      table(
        ['人员', '岗位', '原因'],
        t.exceptions
          .slice(-6)
          .reverse()
          .map((x) => [staffName(x.staffId), x.role, (x.reasons || []).join('、')])
      )
    );
  if (t.warnings?.length) nodes.push(el('p', 'notice warn', t.warnings.join('、')));
  if (t.worked?.length)
    nodes.push(
      el('h3', '', '已交出的实绩'),
      table(
        ['人员', '岗位', '实际时段'],
        t.worked.map((x) => [staffName(x.staffId), x.role, range(x.from, x.to)])
      )
    );
  if (t.feedback?.length)
    nodes.push(
      el(
        'details',
        '',
        el('summary', '', '现场反馈明细'),
        table(
          ['发生时刻', '现场动作', '人员', '登记账号'],
          [...t.feedback]
            .reverse()
            .map((x) => [
              timeText(x.at),
              progressNames[x.action] || x.action,
              x.staffId ? staffName(x.staffId) : '整项作业',
              x.actor
            ])
        )
      )
    );
  for (const kind of ['execution', 'gap']) {
    const h = t.handover?.[kind];
    if (!h) continue;
    nodes.push(
      el(
        'p',
        'notice',
        '交接 · ' +
          (kind === 'execution' ? '现场执行' : '缺口跟办') +
          '　' +
          (h.to || '待核') +
          '　' +
          (h.acceptedAt ? '已于 ' + timeText(h.acceptedAt) + ' 接手' : '等待接手确认')
      )
    );
    if (kind === 'execution') nodes.push(handoverNotes(h));
    if (h.nextCheckAt || h.toShiftId)
      nodes.push(
        grid([
          ['下一次核查', timeText(h.nextCheckAt)],
          ['接班班次', h.toShiftId || '同班']
        ])
      );
    if (h.reason) nodes.push(el('p', 'help', '改投原因　' + h.reason));
  }
  const relevant = (state.view.history || [])
    .filter((h) => h.taskId === t.id)
    .slice(-8)
    .reverse();
  if (relevant.length) {
    const det = el(
      'details',
      '',
      el('summary', '', '最近业务变化'),
      el(
        'div',
        '',
        table(
          ['时刻', '操作', '说明'],
          relevant.map((h) => [
            timeText(h.at),
            actionNames[h.type] || h.type,
            description(h.detail)
          ])
        )
      )
    );
    nodes.push(det);
  }
  showDialog(t.name, ...nodes);
}
function assignForm(t, role, replaceStaffId = null) {
  const list = (t.candidates?.[role] || []).filter((c) => c.staffId !== replaceStaffId);
  const occupied = new Set((t.assignments || []).map((a) => a.staffId));
  const options = list.filter((c) => c.eligible && !occupied.has(c.staffId));
  const select = opSelect(
    '确认承担人',
    options.length
      ? options.map((c) => [c.staffId, (c.name || staffName(c.staffId)) + '（' + c.staffId + '）'])
      : [['', '暂无可确认人选']]
  );
  select.required = true;
  const note = table(
    ['人员', '可派性', '判定依据'],
    list.map((c) => {
      const reasons = (c.reasons || []).map((x) =>
        typeof x === 'string' ? x : x.message || x.code || '待核'
      );
      const pending =
        c.decision || c.status
          ? ['pending', 'unknown', '待核'].includes(c.decision || c.status)
          : reasons.length > 0 && reasons.every((x) => x.includes('待核'));
      const label = occupied.has(c.staffId)
        ? '本项已派'
        : c.eligible
          ? '可派'
          : pending
            ? '待核'
            : '不可派';
      return [
        c.name || staffName(c.staffId),
        badge(label, c.eligible ? '' : 'warn'),
        wfTravelExplanation(c)
      ];
    }),
    '未找到可见候选人，保留当前缺口。'
  );
  const fields = [
    field('岗位　' + role + '／确认承担人', select),
    el('div', '', el('h3', '', '人员条件'), note)
  ];
  const reason = area();
  if (replaceStaffId) fields.unshift(field('换人原因', reason));
  if (!options.length) {
    showDialog('核对人选', ...fields, actions(btn('返回作业', () => taskDetail(t.id))));
    return;
  }
  dialogForm(
    replaceStaffId ? '替换已派人员' : '确认派工',
    t.name + ' · ' + (t.stand || '机位待核') + ' · ' + range(t.start, t.end),
    fields,
    () => {
      const c = { type: 'assign', taskId: t.id, role, staffId: select.value };
      if (replaceStaffId) {
        c.replaceStaffId = replaceStaffId;
        c.reason = reason.value.trim();
      }
      return c;
    },
    replaceStaffId ? '确认替换' : '确认派工',
    () => taskDetail(t.id)
  );
}
function removeForm(t, role, staffId) {
  const reason = area();
  dialogForm(
    '撤回人员分工',
    '撤回 ' + staffName(staffId) + ' 在“' + t.name + '”的 ' + role + ' 分工。',
    [field('撤回原因', reason)],
    () => ({ type: 'unassign', taskId: t.id, role, staffId, reason: reason.value.trim() }),
    '确认撤回',
    () => taskDetail(t.id)
  );
}
function personDetail(s) {
  const tasks = (state.view.tasks || []).filter((t) =>
    (t.assignments || []).some((a) => a.staffId === s.id)
  );
  const nodes = [
    grid([
      ['人员代号', s.id],
      ['班组', s.team || '待核'],
      ['出发地点', s.stand || '待核']
    ]),
    el('h3', '', '有效工作时段'),
    el(
      'p',
      '',
      range(s.availableFrom, s.availableTo) +
        (s.availabilityStatus === 'unknown' ? ' · 时段待核' : ' · 已核实')
    ),
    el('h3', '', '岗位资格'),
    el('p', 'help', wfSkillStatus(s) === 'unknown' ? '资格待核' : '资格已核实'),
    table(
      ['岗位', '有效期（北京时间）', '授权航班范围'],
      (s.skills || []).map((x) => [x.role, range(x.from, x.to), wfSkillScope(x)]),
      wfSkillStatus(s) === 'confirmed' ? '已核实，当前没有岗位授权。' : '暂无已核实的岗位资格。'
    ),
    el('h3', '', '已确认作业'),
    table(
      ['作业', '机位', '时段', '进度'],
      tasks.map((t) => [
        btn(t.name, () => taskDetail(t.id), 'link'),
        t.stand || '待核',
        range(t.start, t.end),
        statusNames[t.status] || t.status
      ]),
      '本班暂无已确认作业。'
    )
  ];
  if (s.movement)
    nodes.push(
      el(
        'p',
        'notice',
        '在途作业　' +
          (taskBy(s.movement.taskId)?.name || s.movement.taskId) +
          '　出发 ' +
          timeText(s.movement.from) +
          (s.movement.holdFrom ? '　实际位置待核' : '')
      )
    );
  const former = (state.view.tasks || []).flatMap((t) =>
    (t.worked || [])
      .filter((x) => x.staffId === s.id)
      .map((x) => [btn(t.name, () => taskDetail(t.id), 'link'), x.role, range(x.from, x.to)])
  );
  if (former.length)
    nodes.push(el('h3', '', '已交出的作业'), table(['作业', '岗位', '本人实际时段'], former));
  if (s.absences?.length)
    nodes.push(
      el('h3', '', '缺勤记录'),
      table(
        ['离岗', '预计／已知结束'],
        s.absences.map((a) => [timeText(a.from), a.to ? timeText(a.to) : '待返岗确认'])
      )
    );
  if (manager())
    nodes.push(
      actions(
        btn('调整人员条件', () => wfStaffForm(s)),
        btn('登记缺勤', () => absenceForm(s)),
        btn('登记返岗', () => returnForm(s))
      )
    );
  showDialog(s.name || s.id, ...nodes);
}
function absenceForm(s) {
  const from = input('datetime-local', nowLocal()),
    to = input('datetime-local', '', false);
  dialogForm(
    '登记缺勤',
    '受影响的待办作业将重新核对；已做工作保留。时间按北京时间。',
    [
      field('人员', el('strong', '', s.name || s.id)),
      field('实际离岗', from),
      field('结束时刻', to, '确认结束时刻未知时留空。')
    ],
    () => {
      if (to.value && to.value <= from.value) throw new Error('结束时刻须晚于离岗时刻。');
      return { type: 'absence', staffId: s.id, from: iso(from.value), to: iso(to.value) };
    },
    '确认缺勤',
    () => personDetail(s)
  );
}
function returnForm(s) {
  const at = input('datetime-local', nowLocal()),
    stand = input('text', '', false);
  dialogForm(
    '登记实际返岗',
    '按现场确认的返岗时点重新核验未来可用性。',
    [
      field('人员', el('strong', '', s.name || s.id)),
      field('实际返岗（北京时间）', at),
      field('返岗所在机位（如已核实）', stand)
    ],
    () => ({
      type: 'return',
      staffId: s.id,
      at: iso(at.value),
      ...(stand.value.trim() ? { stand: stand.value.trim() } : {})
    }),
    '确认返岗',
    () => personDetail(s)
  );
}
function progressForm(t) {
  const travelers = state.view.staff.filter((p) => p.movement?.taskId === t.id);
  const choices =
    {
      planned: ['ack', 'depart', 'arrive', 'start'],
      running: ['pause', 'finish'],
      paused: ['resume'],
      closing: ['release']
    }[t.status] || [];
  if (travelers.length) choices.push('locate');
  const action = opSelect(
    '现场动作',
    choices.map((v) => [v, progressNames[v]])
  );
  const at = input('datetime-local', nowLocal());
  const a = (t.assignments || []).filter(
    (p, i, arr) => arr.findIndex((x) => x.staffId === p.staffId) === i
  );
  const person = opSelect('作业人员', []);
  const personLabel = field('反馈针对的作业人员', person);
  const stand = input('text', '', false),
    position = field('已核实的实际位置', stand);
  const update = () => {
    const locating = action.value === 'locate',
      ids = locating ? travelers.map((p) => p.id) : a.map((p) => p.staffId);
    person.replaceChildren(...ids.map((id) => new Option(staffName(id), id)));
    personLabel.hidden = !['ack', 'depart', 'arrive', 'locate'].includes(action.value);
    position.hidden = !locating;
    stand.required = locating;
  };
  action.addEventListener('change', update);
  update();
  dialogForm(
    '现场反馈',
    t.name + ' · 记录实际发生时间。班组按授权反馈，前序未完成时应保留到场等待。',
    [field('现场动作', action), personLabel, position, field('实际发生时刻（北京时间）', at)],
    () => {
      const c = { type: 'progress', taskId: t.id, action: action.value, at: iso(at.value) };
      if (['ack', 'depart', 'arrive', 'locate'].includes(action.value)) {
        if (!person.value) throw new Error('尚无对应人员可反馈。');
        c.staffId = person.value;
      }
      if (action.value === 'locate') c.stand = stand.value.trim();
      return c;
    },
    '提交现场反馈',
    () => taskDetail(t.id)
  );
}
function cancelForm(t) {
  const reason = area(),
    at = input('datetime-local', nowLocal());
  dialogForm(
    '撤销本项作业',
    t.name + ' · 如已开始，须按现场实际完成收尾并确认释放。',
    [field('撤销原因', reason), field('决定时刻（北京时间）', at)],
    () => ({ type: 'cancel', taskId: t.id, reason: reason.value.trim(), at: iso(at.value) }),
    '确认撤销本项',
    () => taskDetail(t.id)
  );
}
function prerequisiteForm(t, p) {
  const at = input('datetime-local', nowLocal());
  dialogForm(
    '确认外部前序完成',
    p.name + ' · 责任方 ' + p.owner,
    [field('实际完成时刻（北京时间）', at)],
    () => ({ type: 'confirmPrerequisite', taskId: t.id, name: p.name, at: iso(at.value) }),
    '确认完成',
    () => taskDetail(t.id)
  );
}
function reviseForm(t) {
  const names = { start: '预计开始', end: '预计结束', earliestStart: '允许最早开工' };
  const limits = {
    arrival: wfLimitEditor(t, 'arrival', 'latestArrival', '最晚到位'),
    completion: wfLimitEditor(t, 'completion', 'latestEnd', '最晚完成')
  };
  const roles = wfRoleEditor(t.needs);
  const times = Object.fromEntries(
    Object.keys(names).map((k) => [k, input('datetime-local', localTime(t[k]), false)])
  );
  const owner = input('text', t.owner),
    at = input('datetime-local', nowLocal()),
    reason = area();
  const deps = opSelect(
    '前序作业',
    state.view.tasks.filter((x) => x.id !== t.id).map((x) => [x.id, x.name + ' · ' + x.id])
  );
  deps.multiple = true;
  deps.size = 3;
  for (const opt of deps.options) opt.selected = t.dependsOn.includes(opt.value);
  const old = t.externalPrerequisites || [],
    locked = old.some((x) => x.confirmedAt),
    rows = el('div', 'role-list');
  function add(p = {}) {
    const name = input('text', p.name),
      responsible = input('text', p.owner),
      expected = input('datetime-local', localTime(p.expectedAt), false);
    const row = el(
      'div',
      'role-row',
      field('前序事项名称', name),
      field('前序责任方', responsible),
      field('预计完成时刻', expected),
      btn('移除此事项', () => row.remove(), 'small')
    );
    row.read = () => ({
      name: name.value.trim(),
      owner: responsible.value.trim(),
      ...(expected.value
        ? {
            expectedAt:
              expected.value === localTime(p.expectedAt) ? p.expectedAt : iso(expected.value)
          }
        : {})
    });
    rows.append(row);
  }
  old.forEach((p) => {
    if (!locked) add(p);
  });
  const external = locked
    ? el('p', 'help', '已确认的外部前序保留，详情页可核对实际完成时刻。')
    : el(
        'div',
        '',
        rows,
        btn('增加外部前序', () => add(), 'small')
      );
  const fields = [
    ...Object.entries(times).map(([k, n]) => field(names[k] + '（北京时间）', n)),
    limits.arrival.node,
    limits.completion.node,
    roles.node,
    field('当前跟办账号', owner),
    field('前序作业（可多选）', deps),
    el('h3', '', '外部前序'),
    external,
    field('调整原因', reason),
    field('调整登记时刻', at)
  ];
  dialogForm(
    '调整作业条件',
    t.name + ' · 调整后重新核验已有分工。',
    fields,
    () => {
      const changes = {};
      for (const [k, node] of Object.entries(times))
        if (node.value !== localTime(t[k])) changes[k] = iso(node.value);
      if (
        Boolean(times.start.value) !== Boolean(times.end.value) ||
        (times.end.value && times.end.value <= times.start.value)
      )
        throw new Error('计划起止须同时填写，且结束晚于开始。');
      const policies = { arrival: limits.arrival.policy(), completion: limits.completion.policy() };
      for (const [label, key] of [
        ['arrival', 'latestArrival'],
        ['completion', 'latestEnd']
      ]) {
        const next = limits[label].value();
        if (next !== (t[key] || null)) changes[key] = next;
      }
      if (
        Object.keys(policies).some((k) => policies[k] !== (t.missingLimitPolicy?.[k] || 'unknown'))
      )
        changes.missingLimitPolicy = policies;
      const needs = roles.read();
      if (
        Object.keys(needs).length !== Object.keys(t.needs).length ||
        Object.entries(needs).some(([role, n]) => n !== t.needs[role])
      )
        changes.needs = needs;
      if (owner.value.trim() !== t.owner) changes.owner = owner.value.trim();
      const selected = [...deps.selectedOptions].map((o) => o.value);
      if (selected.length !== t.dependsOn.length || selected.some((x) => !t.dependsOn.includes(x)))
        changes.dependsOn = selected;
      if (!locked) {
        const next = [...rows.children].map((r) => r.read()),
          norm = (items) => items.map((p) => [p.name, p.owner, p.expectedAt || '']);
        if (JSON.stringify(norm(next)) !== JSON.stringify(norm(old)))
          changes.externalPrerequisites = next;
      }
      if (!Object.keys(changes).length) throw new Error('请先调整至少一个条件。');
      return {
        type: 'reviseTask',
        taskId: t.id,
        changes,
        reason: reason.value.trim(),
        at: iso(at.value)
      };
    },
    '保存调整',
    () => taskDetail(t.id)
  );
}
function correctForm(t) {
  const values = [
    ['actualStart', '实际开工'],
    ['actualEnd', '实际结束']
  ].filter(([k]) => t[k]);
  const key = opSelect('更正事项', values),
    value = input('datetime-local', localTime(t[key.value])),
    reason = area(),
    at = input('datetime-local', nowLocal());
  key.addEventListener('change', () => {
    value.value = localTime(t[key.value]);
  });
  dialogForm(
    '更正已登记实绩',
    t.name + ' · 更正保留原时刻与原因，须与人员到位及其他进度记录一致。',
    [
      field('更正事项', key),
      field('更正后的实际时刻', value),
      field('更正原因', reason),
      field('登记更正时刻', at)
    ],
    () => ({
      type: 'correctProgress',
      taskId: t.id,
      field: key.value,
      value: iso(value.value),
      reason: reason.value.trim(),
      at: iso(at.value)
    }),
    '确认更正',
    () => taskDetail(t.id)
  );
}
function handoverForm(t, accept) {
  const kinds = ['execution', 'gap'].filter((k) =>
    accept
      ? wfCanAccept(t, k)
      : k === 'gap'
        ? t.status === 'planned' && sum(t.gaps) > 0
        : ['running', 'paused', 'closing'].includes(t.status)
  );
  const kind = opSelect(
    '责任类型',
    kinds.map((k) => [k, k === 'execution' ? '现场执行责任' : '缺口跟办责任'])
  );
  const who = input('text'),
    at = input('datetime-local', nowLocal());
  const label = field('接手人', who);
  const from = opSelect(
    '交出人员',
    (t.assignments || []).map((a) => [a.staffId, a.role + '／' + staffName(a.staffId)])
  );
  const replacement = opSelect(
    '接手人员',
    (state.view.staff || [])
      .filter((p) => !(t.assignments || []).some((a) => a.staffId === p.id))
      .map((p) => [p.id, p.name + '（' + p.id + '）'])
  );
  const until = input('datetime-local', localTime(t.end), false),
    fromLabel = field('交出人员', from),
    nextLabel = field('接手人员', replacement),
    endLabel = field('剩余工作预计结束', until);
  const completed = area(),
    remaining = area();
  for (const n of [completed, remaining]) {
    n.maxLength = 250;
    n.required = false;
    n.readOnly = accept;
  }
  const noteFields = el('div', 'form', field('已做工作', completed), field('剩余工作', remaining));
  const checkAt = input('datetime-local', '', false),
    shift = input('text', t.scopeShiftId || '本班', false),
    changeReason = area();
  const checkLabel = field('下一次核查时刻（北京时间）', checkAt),
    shiftLabel = field('接班班次', shift);
  const causeLabel = field('改投原因', changeReason);
  checkAt.readOnly = shift.readOnly = accept;
  const text = el('p', 'help');
  function show() {
    const execution = kind.value === 'execution';
    text.textContent = accept
      ? '拟接手人　' + (t.handover?.[kind.value]?.to || '待核')
      : execution
        ? '由接手人员或其授权班组登录确认。'
        : '请填写接班调度员的值班账号。';
    label.hidden = accept || execution;
    who.required = !label.hidden;
    fromLabel.hidden = nextLabel.hidden = accept || !execution;
    replacement.required = !nextLabel.hidden;
    endLabel.hidden = !accept || !execution;
    noteFields.hidden = !execution;
    const existing = t.handover?.[kind.value];
    causeLabel.hidden = accept || !existing || Boolean(existing.acceptedAt);
    changeReason.required = false;
    const updateCause = () => {
      const replacementId = execution ? replacement.value : who.value.trim();
      changeReason.required = !causeLabel.hidden && replacementId !== existing?.to;
    };
    replacement.onchange = who.oninput = updateCause;
    updateCause();
    if (accept) {
      checkAt.value = localTime(existing?.nextCheckAt);
      shift.value = existing?.toShiftId || t.scopeShiftId || '本班';
    }
    if (accept && execution) {
      const offered = t.handover.execution;
      completed.value = offered.completedWork || '';
      remaining.value = offered.remainingWork || '';
      completed.placeholder = remaining.placeholder = '未填写';
    }
  }
  kind.addEventListener('change', show);
  show();
  dialogForm(
    accept ? '确认接手' : '提出交接',
    t.name + ' · 执行责任与缺口跟办分别生效。',
    [
      field('交接内容', kind),
      text,
      label,
      fromLabel,
      nextLabel,
      noteFields,
      shiftLabel,
      checkLabel,
      causeLabel,
      field('交接时刻（北京时间）', at),
      endLabel
    ],
    () => {
      const c = {
        type: accept ? 'acceptHandover' : 'offerHandover',
        taskId: t.id,
        kind: kind.value,
        at: iso(at.value)
      };
      if (!accept) {
        c.to = kind.value === 'gap' ? who.value.trim() : replacement.value;
        if (checkAt.value) c.nextCheckAt = iso(checkAt.value);
        if (shift.value.trim()) c.toShiftId = shift.value.trim();
        if (!causeLabel.hidden) c.reason = changeReason.value.trim();
      }
      if (!accept && kind.value === 'execution') {
        c.fromStaffId = from.value;
        if (completed.value.trim()) c.completedWork = completed.value.trim();
        if (remaining.value.trim()) c.remainingWork = remaining.value.trim();
      }
      if (accept && kind.value === 'execution' && until.value) c.until = iso(until.value);
      return c;
    },
    accept ? '确认接手责任' : '提交拟交接',
    () => taskDetail(t.id)
  );
}
function flightChange(f) {
  const stand = input('text', f.stand || '', false),
    time = input('datetime-local', localTime(f.scheduledAt), false),
    at = input('datetime-local', nowLocal());
  dialogForm(
    '调整航班安排',
    f.number + ' · ' + f.date + ' · ' + dirName(f.direction) + '。提交后核对相关作业和人员缺口。',
    [
      field('新机位', stand),
      field('新预计时刻（北京时间）', time),
      wfTimeChangePreview(f, time),
      field('确认变更时刻（北京时间）', at)
    ],
    () => {
      const c = { type: 'changeFlight', flightId: f.id, at: iso(at.value) };
      if (stand.value.trim() !== (f.stand || '')) c.stand = stand.value.trim() || null;
      if (time.value !== localTime(f.scheduledAt)) c.scheduledAt = iso(time.value);
      if (!('stand' in c) && !('scheduledAt' in c)) throw new Error('请至少变更机位或预计时刻。');
      return c;
    },
    '确认调整'
  );
}
function flightForm() {
  const id = input(),
    number = input(),
    date = input('date', nowLocal().slice(0, 10)),
    direction = opSelect('方向', [
      ['arrival', '进港'],
      ['departure', '离港']
    ]);
  const stand = input('text', '', false),
    scheduled = input('datetime-local', '', false);
  dialogForm(
    '登记航班',
    '航班代号用于区分相邻运行日及进出港航段。',
    [
      field('本航班唯一代号', id),
      field('航班号', number),
      field('运行日', date),
      field('航段方向', direction),
      field('机位', stand, '未核实时可留空。'),
      field('预计时刻（北京时间）', scheduled)
    ],
    () => ({
      type: 'upsertFlight',
      flight: {
        id: id.value.trim(),
        number: number.value.trim(),
        date: date.value,
        direction: direction.value,
        stand: stand.value.trim() || null,
        scheduledAt: iso(scheduled.value)
      }
    }),
    '登记航班'
  );
}
function taskForm() {
  const flights = state.view.flights || [];
  if (!flights.length) {
    silence('请先登记航班，再添加试点作业。', true);
    return;
  }
  const id = input(),
    name = input(),
    occ = input('text', '', false),
    flight = opSelect(
      '所属航班',
      flights.map((f) => [f.id, f.number + ' · ' + f.date + ' · ' + dirName(f.direction)])
    );
  const stand = input('text', flights[0].stand, false),
    start = input('datetime-local', '', false),
    end = input('datetime-local', '', false),
    owner = input('text', state.actor.id);
  const roles = wfRoleEditor({});
  const arrival = wfLimitEditor({}, 'arrival', 'latestArrival', '最晚到位');
  const completion = wfLimitEditor({}, 'completion', 'latestEnd', '最晚完成');
  const scope = input('text', '本班', true);
  const dep = opSelect('前序作业', []);
  dep.multiple = true;
  dep.size = 4;
  function populateDeps() {
    dep.replaceChildren();
    for (const t of state.view.tasks || []) {
      const o = el('option', '', t.name + ' · ' + flightName(t.flightId) + ' · ' + t.id);
      o.value = t.id;
      dep.append(o);
    }
  }
  populateDeps();
  flight.addEventListener('change', () => {
    stand.value = flightBy(flight.value)?.stand || '';
  });
  dialogForm(
    '新增保障作业',
    '人数按岗位填写。已确认的占用时段须同时给出起止时刻。',
    [
      field('所属航班', flight),
      field('作业唯一代号', id),
      field('作业名称', name),
      field('同类作业发生次序', occ, '同航班发生多次同种作业时填写。'),
      field('作业机位', stand),
      field('预计开始（北京时间）', start),
      field('预计结束（北京时间）', end),
      arrival.node,
      completion.node,
      field('归属班次', scope),
      field('当前跟办账号', owner),
      roles.node,
      field('前序作业（可多选）', dep)
    ],
    () => {
      if (Boolean(start.value) !== Boolean(end.value))
        throw new Error('请同时给出起止时刻，或同时留空。');
      if (start.value && end.value <= start.value) throw new Error('结束时刻须晚于开始时刻。');
      const needs = roles.read();
      const task = {
        id: id.value.trim(),
        name: name.value.trim(),
        flightId: flight.value,
        stand: stand.value.trim() || null,
        start: iso(start.value),
        end: iso(end.value),
        owner: owner.value.trim(),
        scopeShiftId: scope.value.trim(),
        latestArrival: arrival.value(),
        latestEnd: completion.value(),
        missingLimitPolicy: { arrival: arrival.policy(), completion: completion.policy() },
        needs,
        dependsOn: [...dep.selectedOptions].map((o) => o.value),
        status: 'planned',
        assignments: []
      };
      if (occ.value.trim()) task.occurrence = occ.value.trim();
      return { type: 'addTask', task };
    },
    '登记作业'
  );
}
function importForm() {
  const ver = state.version;
  if (!supervisor()) return;
  const file = input('file');
  file.accept = '.json,application/json';
  const preview = el('p', 'notice', '先选择本机班次文件。'),
    err = el('div', 'form-error');
  err.hidden = true;
  const confirm = input('checkbox', '', false);
  confirm.required = true;
  const send = el('button', 'primary', '确认导入');
  send.type = 'submit';
  send.disabled = true;
  const ackLabel = field('我已核对替换范围', confirm);
  let payload = null,
    loadNo = 0;
  file.addEventListener('change', async () => {
    const which = ++loadNo,
      selected = file.files?.[0];
    payload = null;
    send.disabled = true;
    confirm.checked = false;
    err.hidden = true;
    if (!selected) {
      preview.textContent = '先选择本机班次文件。';
      return;
    }
    try {
      if (selected.size > 8 * 1024 * 1024)
        throw new Error('文件超过 8 MiB，请提供单个试点班次文件。');
      const obj = JSON.parse(await selected.text());
      if (which !== loadNo) return;
      if (
        !obj ||
        !Array.isArray(obj.flights) ||
        !Array.isArray(obj.staff) ||
        !Array.isArray(obj.tasks)
      )
        throw new Error('文件缺少航班、人员或作业清单。');
      payload = obj;
      preview.textContent =
        '将导入 ' +
        obj.flights.length +
        ' 个航段、' +
        obj.staff.length +
        ' 名人员、' +
        obj.tasks.length +
        ' 项作业。当前工作台显示 ' +
        (state.view.tasks || []).length +
        ' 项作业。';
      send.disabled = false;
    } catch (e) {
      if (which === loadNo) {
        err.textContent = errText(e);
        err.hidden = false;
        preview.textContent = '未选择可用文件。';
      }
    }
  });
  const form = el(
    'form',
    'form',
    el('p', 'notice warn', '导入用于替换当前试点的完整班次快照，提交前请按值班安排留存备份。'),
    field('选择班次文件', file),
    preview,
    ackLabel,
    err,
    el('div', 'form-actions', btn('返回', closeDialog), send)
  );
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (!payload || !confirm.checked || send.disabled) return;
    send.disabled = true;
    err.hidden = true;
    try {
      await write('/api/import', { state: payload }, ver);
    } catch (e) {
      err.textContent = errText(e);
      err.hidden = false;
      if (!dialog.open) silence(errText(e), true);
    } finally {
      send.disabled = false;
    }
  });
  showDialog('导入完整班次', form);
}
refresh(false);
// Keep an open form at the revision the operator reviewed. The service checks it again on submit.
let polling = false;
async function followChanges() {
  if (
    polling ||
    !state.actor ||
    state.loading ||
    state.pending ||
    document.hidden ||
    dialog.open ||
    document.activeElement?.matches('input,textarea,select')
  )
    return;
  const actorId = state.actor.id,
    version = state.version;
  polling = true;
  try {
    const r = await api('/api/state');
    if (
      state.actor?.id !== actorId ||
      state.loading ||
      dialog.open ||
      state.pending ||
      state.version !== version ||
      r.version < version
    )
      return;
    if (r.version !== version || state.stale) await refresh(false);
    else if (
      state.page === 'tasks' &&
      wfTimeDrivenCases(r.view) !== wfTimeDrivenCases(state.view)
    ) {
      // A reminder may become due while the roster revision stays unchanged.
      state.view = r.view;
      render();
    }
  } catch (e) {
    if (e.status === 401 && state.actor?.id === actorId) loginShell('登录已过期，请重新登录。');
    else if (!state.stale && !dialog.open && state.actor?.id === actorId) {
      state.stale = true;
      render();
    }
  } finally {
    polling = false;
  }
}
setInterval(followChanges, 15000);
