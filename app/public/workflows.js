'use strict';
// Forms use the same versioned command submission as the task board. The server
// decides whether a proposed change is still valid against the latest roster.
const wfNoticeLabels = {
  pending: '待认领',
  claimed: '已认领',
  resolved: '已销项'
};
function wfNoticeList() {
  const notices = state.view.notices || [];
  const status = opSelect('通知状态', [
    ['open', '未销项'],
    ['pending', '待认领'],
    ['claimed', '已认领'],
    ['resolved', '已销项'],
    ['all', '全部通知']
  ]);
  const content = el('div');
  function update() {
    const list = notices.filter(
      (n) =>
        status.value === 'all' ||
        (status.value === 'open' ? n.status !== 'resolved' : n.status === status.value)
    );
    content.replaceChildren(
      table(
        ['通知编号', '航班号', '待核事项', '责任人', '状态', '核对'],
        list.map((n) => [
          n.id,
          n.number,
          n.note,
          n.owner || '待认领',
          wfNoticeLabels[n.status] || n.status,
          btn('查看通知', () => wfNoticeDetail(n), 'link')
        ]),
        '当前筛选下没有通知。'
      )
    );
  }
  status.addEventListener('change', update);
  update();
  return panel(
    '航段待核通知',
    el('div', '', field('筛选通知', status), content),
    manager() ? btn('登记待核通知', wfRegisterNotice, 'small') : null
  );
}
function wfRegisterNotice() {
  const id = input();
  const number = input();
  const date = input('date', '', false);
  const direction = opSelect('已知方向', [
    ['', '方向待核'],
    ['arrival', '进港'],
    ['departure', '离港']
  ]);
  const leg = input('text', '', false);
  const stand = input('text', '', false);
  const time = input('datetime-local', '', false);
  const note = area();
  dialogForm(
    '登记待核通知',
    '登记来报内容后核对航段。销项前，已经确认的分工继续有效。',
    [
      field('通知编号', id, '再次收到同一通知时沿用原编号。'),
      field('来报航班号', number),
      field('已知运行日', date),
      field('已知方向', direction),
      field('已知航段标识', leg),
      field('来报机位', stand),
      field('来报预计时刻（北京时间）', time),
      field('待核事项', note)
    ],
    () => {
      const cmd = {
        type: 'registerNotice',
        noticeId: id.value.trim(),
        number: number.value.trim(),
        note: note.value.trim()
      };
      if (date.value) cmd.date = date.value;
      if (direction.value) cmd.direction = direction.value;
      if (leg.value.trim()) cmd.leg = leg.value.trim();
      if (stand.value.trim()) cmd.stand = stand.value.trim();
      if (time.value) cmd.scheduledAt = iso(time.value);
      return cmd;
    },
    '保存待核通知'
  );
}
function wfNoticeDetail(n) {
  const candidates = (n.candidateFlightIds || []).map(flightBy).filter(Boolean);
  const fields = [
    grid([
      ['通知编号', n.id],
      ['航班号', n.number],
      ['处理状态', wfNoticeLabels[n.status] || n.status],
      ['责任人', n.owner || '待认领'],
      ['来报运行日', n.date || '待核'],
      ['来报方向', dirName(n.direction)],
      ['来报机位', n.stand || '未提供'],
      ['来报预计时刻', n.scheduledAt ? timeText(n.scheduledAt) : '未提供']
    ]),
    el('h3', '', '待核事项'),
    el('p', '', n.note),
    el('h3', '', '可核对航段'),
    table(
      ['航段代号', '航班', '运行日', '方向', '当前机位'],
      candidates.map((f) => [f.id, f.number, f.date, dirName(f.direction), f.stand || '待核']),
      '当前没有匹配航段。请先在航班计划核对并登记实际航段。'
    )
  ];
  if (n.status !== 'resolved' && n.needsClarification?.length) {
    fields.push(el('p', 'notice warn', '需核实：' + n.needsClarification.join('、')));
  }
  if (n.status === 'resolved') {
    fields.push(
      grid([
        ['确认航段', n.flightId || '—'],
        ['处置方式', n.disposition === 'superseded' ? '旧通知已被后续通知取代' : '按核实内容更新'],
        ['核实说明', n.resolution || '—']
      ])
    );
  } else if (manager()) {
    const controls = actions();
    if (n.status === 'pending') {
      controls.append(btn('认领通知', () => wfClaimNotice(n), 'primary'));
    } else if (n.owner === state.actor.id || supervisor()) {
      if (candidates.length) {
        controls.append(btn('核实并销项', () => wfResolveNotice(n, candidates), 'primary'));
      }
      if (supervisor() && n.owner !== state.actor.id) {
        controls.append(btn('重新认领', () => wfClaimNotice(n)));
      }
    }
    fields.push(controls);
  }
  showDialog('通知详情 · ' + n.id, ...fields);
}
function wfClaimNotice(n) {
  const reason = area();
  const transfer = n.status === 'claimed';
  reason.required = transfer;
  dialogForm(
    '认领通知',
    n.number + ' · ' + n.note,
    [
      field('本次认领账号', el('strong', '', state.actor.id)),
      field(transfer ? '接替认领原因' : '认领备注', reason)
    ],
    () => ({
      type: 'claimNotice',
      noticeId: n.id,
      owner: state.actor.id,
      ...(reason.value.trim() ? { reason: reason.value.trim() } : {})
    }),
    '确认认领',
    () => wfNoticeDetail(n)
  );
}
function wfResolveNotice(n, candidates) {
  const flights = opSelect('核实后的航段', [
    ['', '请选择已核实的航段'],
    ...candidates.map((f) => [
      f.id,
      f.id + ' · ' + f.date + ' · ' + dirName(f.direction) + ' · ' + f.number
    ])
  ]);
  flights.required = true;
  const disposition = opSelect('处置方式', [
    ['apply', '按核实内容更新'],
    ['superseded', '旧通知已被后续通知取代']
  ]);
  const reason = area();
  const at = input('datetime-local', nextMinute());
  const updated = [
    n.stand ? '机位 ' + n.stand : '',
    n.scheduledAt ? '预计时刻 ' + timeText(n.scheduledAt) : ''
  ]
    .filter(Boolean)
    .join('，');
  dialogForm(
    '核实并销项',
    updated
      ? '来报内容：' + updated + '。请按核实结果选择处置方式。'
      : '记录本次核对所明确的航段。',
    [
      field('通知编号', el('strong', '', n.id)),
      field('核实后的航段', flights),
      field('处置方式', disposition),
      field('核实依据', reason),
      field('核实生效时刻（北京时间）', at)
    ],
    () => ({
      type: 'resolveNotice',
      noticeId: n.id,
      flightId: flights.value,
      disposition: disposition.value,
      reason: reason.value.trim(),
      at: iso(at.value)
    }),
    '确认销项',
    () => wfNoticeDetail(n)
  );
}
function wfLimitEditor(t, phase, timestamp, label) {
  const known = Boolean(t[timestamp]);
  const prior = t.missingLimitPolicy?.[phase] || 'unknown';
  const mode = opSelect(
    label + '口径',
    [
      ['unknown', '待核'],
      ['fixed', '已核实时间'],
      ['notApplicable', '机场确认不适用']
    ],
    known ? 'fixed' : prior
  );
  const time = input('datetime-local', localTime(t[timestamp]), false);
  const timeLabel = field(label + '（北京时间）', time);
  function sync() {
    time.required = mode.value === 'fixed';
    timeLabel.hidden = !time.required;
  }
  mode.addEventListener('change', sync);
  sync();
  return {
    node: el('div', 'form limit-field', field(label + '口径', mode), timeLabel),
    value() {
      if (mode.value === 'fixed' && !time.value) throw new Error('请填写' + label + '。');
      return mode.value === 'fixed'
        ? localTime(t[timestamp]) === time.value
          ? t[timestamp]
          : iso(time.value)
        : null;
    },
    policy() {
      return mode.value === 'notApplicable' ? 'notApplicable' : 'unknown';
    }
  };
}
function wfLimitsText(task, fieldName, key) {
  if (task[fieldName]) return timeText(task[fieldName]);
  return task.missingLimitPolicy?.[key] === 'notApplicable' ? '机场确认不适用' : '待核';
}
function wfReadNeeds(list) {
  const needs = Object.create(null);
  for (const row of list.children) {
    const role = row.querySelector('.need-role').value.trim();
    const count = Number(row.querySelector('.need-count').value);
    if (!role || Object.hasOwn(needs, role)) throw new Error('岗位名称不能为空或重复。');
    if (!Number.isSafeInteger(count) || count < 1 || count > 999)
      throw new Error('岗位人数须为1至999的整数。');
    needs[role] = count;
  }
  if (!Object.keys(needs).length) throw new Error('至少应指定一个岗位。');
  return needs;
}
function wfRoleEditor(initial) {
  const list = el('div', 'role-list');
  function add(roleName = '', count = 1) {
    const role = input('text', roleName);
    const value = input('number', String(count));
    value.min = '1';
    value.max = '999';
    value.step = '1';
    role.className = 'need-role';
    value.className = 'need-count';
    const row = el('div', 'role-row', field('岗位名称', role), field('人数', value));
    row.append(
      btn(
        '移除此岗位',
        () => {
          if (list.children.length === 1) silence('至少应保留一个岗位。', true);
          else row.remove();
        },
        'small'
      )
    );
    list.append(row);
  }
  for (const [role, count] of Object.entries(initial || {})) add(role, count);
  if (!list.children.length) add();
  return {
    node: el(
      'div',
      '',
      el('h3', '', '所需岗位'),
      list,
      actions(btn('增加一个岗位', () => add(), 'small'))
    ),
    read: () => wfReadNeeds(list)
  };
}
function wfTravelExplanation(candidate) {
  const body = el('div', 'candidate-evidence');
  if (candidate.reasons?.length) {
    body.append(el('p', 'help', candidate.reasons.join('、')));
  }
  const qualification = candidate.qualification;
  if (qualification) {
    const covered =
      qualification.covered === true
        ? '全段覆盖'
        : qualification.covered === false
          ? '未覆盖全段'
          : '待核';
    body.append(
      el(
        'details',
        '',
        el('summary', '', '岗位资质 · ' + qualification.role + ' · ' + covered),
        grid([
          ['作业全段', range(qualification.taskStart, qualification.taskEnd)],
          ['人员值班时段', range(qualification.dutyFrom, qualification.dutyTo)],
          ['资格覆盖', covered]
        ])
      )
    );
  }
  function leg(step, title) {
    if (!step) return;
    const source = step.from || '起点待核';
    const target = step.to || '终点待核';
    const route = Number.isFinite(step.routeMinutes) ? step.routeMinutes + ' 分钟' : '通行用时待核';
    const task = step.relatedTaskId ? taskBy(step.relatedTaskId) : null;
    const detail = el(
      'details',
      '',
      el(
        'summary',
        '',
        title +
          ' · ' +
          source +
          ' → ' +
          target +
          (Number.isFinite(step.slackMinutes)
            ? (step.slackMinutes < 0
                ? ' · 晚 ' + Math.abs(step.slackMinutes)
                : ' · 余 ' + step.slackMinutes) + ' 分钟'
            : ' · 待核')
      ),
      grid([
        ['相邻作业', task?.name || step.relatedTaskId || '班次起点'],
        ['核实出发', timeText(step.departAt)],
        ['通行用时', route],
        ['最早到位', timeText(step.earliestArrivalAt)],
        ['要求到位', timeText(step.deadlineAt)],
        ['时限余量', Number.isFinite(step.slackMinutes) ? step.slackMinutes + ' 分钟' : '待核']
      ])
    );
    body.append(detail);
  }
  leg(candidate.travel?.inbound, '前段转场');
  leg(candidate.travel?.outbound, '后段转场');
  if (!body.childElementCount) body.append(el('span', 'help', '待核实岗位和作业条件'));
  return body;
}
function wfGapFollowups(t) {
  const items = (t.gapFollowups || []).filter(
    (i) => i.missing > 0 || i.lastConfirmedAt || i.contacts?.length
  );
  if (!items.length || (!manager() && state.actor?.role !== 'viewer')) return null;
  return el(
    'section',
    'task-subsection',
    el('h3', '', '缺额回查'),
    table(
      ['岗位／缺额', '跟办责任', '下一次联系', '最近回查／说明', '操作'],
      items.map((i) => [
        i.role + (i.missing ? ' · 缺 ' + i.missing + ' 人' : ' · 名额已落实'),
        i.owner || t.owner || '待确认',
        i.missing ? wfGapDeadline(i) : timeText(i.lastConfirmedAt),
        el(
          'div',
          '',
          i.lastReviewAt ? timeText(i.lastReviewAt) : '未登记',
          el('p', 'help', i.note || i.reason || '—'),
          wfContactHistory(i)
        ),
        manager() && i.missing > 0 ? btn('登记回查', () => wfGapReviewForm(t, i), 'small') : '—'
      ])
    )
  );
}
function wfContactHistory(item) {
  if (!item.contacts?.length) return null;
  return el(
    'details',
    '',
    el('summary', '', '历次联系（' + item.contacts.length + '）'),
    table(
      ['联系时刻', '经办', '缺额', '跟办', '约定联系', '联系结果'],
      item.contacts.map((c) => [
        timeText(c.at),
        c.actor,
        c.missing,
        c.owner,
        timeText(c.nextContactAt),
        c.note
      ])
    )
  );
}
function wfStayForm(t) {
  const reason = area();
  const at = input('datetime-local', nextMinute());
  dialogForm(
    '确认继续原位',
    t.name + ' · 当前现场 ' + (t.actualStand || t.stand),
    [field('继续在原机位办理的依据', reason), field('现场核实时刻（北京时间）', at)],
    () => ({
      type: 'confirmWorkSite',
      taskId: t.id,
      reason: reason.value.trim(),
      at: iso(at.value)
    }),
    '登记原位决定',
    () => taskDetail(t.id)
  );
}
function wfGapDeadline(i) {
  const due = i.status === 'due';
  if (!i.nextContactAt) return badge('待定联系时间', 'warn');
  return el(
    'div',
    '',
    timeText(i.nextContactAt),
    due ? badge('到期回查', 'warn') : badge('已约回查')
  );
}
function wfTimeDrivenCases(view) {
  const due = [];
  for (const task of view.tasks) {
    const escalation = task.handoverEscalation;
    if (escalation)
      due.push([task.id, escalation.status, escalation.temporaryOwner, escalation.reviewDue]);
    for (const followup of task.gapFollowups || []) {
      if (followup.status === 'due') due.push([task.id, followup.role]);
    }
  }
  return JSON.stringify(due);
}
function wfCanAccept(task, kind) {
  const offer = task.handover?.[kind];
  if (!offer || offer.acceptedAt) return false;
  const actor = state.actor;
  if (kind === 'gap') return manager() && actor.id === offer.to;
  const recipient = staffBy(offer.to);
  return actor.staffId
    ? actor.staffId === offer.to
    : Boolean(actor.team && recipient?.team === actor.team);
}
function wfGapReviewForm(t, item) {
  const owner = input('text', item.owner || t.owner || state.actor.id);
  const next = input('datetime-local', localTime(item.nextContactAt), true);
  const note = area();
  const at = input('datetime-local', nowLocal());
  dialogForm(
    '登记缺额回查',
    t.name + ' · ' + item.role + '尚缺 ' + item.missing + ' 人。',
    [
      field('缺口跟办账号', owner),
      field('本次联系时刻（北京时间）', at),
      field('下一次联系时刻（北京时间）', next),
      field('联系结果及下一动作', note)
    ],
    () => ({
      type: 'reviewGap',
      taskId: t.id,
      role: item.role,
      owner: owner.value.trim(),
      at: iso(at.value),
      nextContactAt: iso(next.value),
      note: note.value.trim()
    }),
    '保存回查安排',
    () => taskDetail(t.id)
  );
}
function wfShiftForm(t) {
  const scope = input('text', t.scopeShiftId || '本班');
  const reason = area();
  const at = input('datetime-local', nowLocal());
  dialogForm(
    '登记作业归属班次',
    t.name,
    [field('归属班次', scope), field('归属依据', reason), field('登记时刻（北京时间）', at)],
    () => ({
      type: 'setTaskShift',
      taskId: t.id,
      scopeShiftId: scope.value.trim(),
      reason: reason.value.trim(),
      at: iso(at.value)
    }),
    '保存归属班次',
    () => taskDetail(t.id)
  );
}
function wfMoveForm(t) {
  const stand = input('text', flightBy(t.flightId)?.stand || '');
  const departure = input('datetime-local', nowLocal());
  const arrival = input('datetime-local', nowLocal());
  const until = input('datetime-local', localTime(t.end), true);
  const completed = area();
  const remaining = area();
  completed.maxLength = remaining.maxLength = 250;
  dialogForm(
    '登记在办迁位',
    t.name + ' · 原实际地点 ' + (t.actualStand || t.stand || '待核'),
    [
      field('迁往机位', stand),
      field('离开原机位时刻（北京时间）', departure),
      field('抵达新机位时刻（北京时间）', arrival),
      field('余项预计结束时刻（北京时间）', until),
      field('原位已做工作', completed),
      field('新机位待做工作', remaining)
    ],
    () => {
      if (arrival.value < departure.value || until.value <= arrival.value)
        throw new Error('核对离开、到达及余项结束时刻的先后。');
      return {
        type: 'relocateTask',
        taskId: t.id,
        stand: stand.value.trim(),
        departAt: iso(departure.value),
        at: iso(arrival.value),
        until: iso(until.value),
        completedWork: completed.value.trim(),
        remainingWork: remaining.value.trim()
      };
    },
    '确认在办迁位',
    () => taskDetail(t.id)
  );
}
function wfMoves(t) {
  const items = t.siteMoves || [];
  if (!items.length) return null;
  return el(
    'section',
    'task-subsection',
    el('h3', '', '现场迁位记录'),
    table(
      ['原机位 → 新机位', '离开／到达', '余项预计结束', '原位已做', '新位余项'],
      items.map((m) => [
        m.fromStand + ' → ' + m.toStand,
        range(m.departAt, m.arriveAt),
        timeText(m.until),
        m.completedWork,
        m.remainingWork
      ])
    )
  );
}
function wfDownloadReport(report) {
  const blob = new Blob([JSON.stringify(report, null, 2) + '\n'], {
    type: 'application/json;charset=utf-8'
  });
  const url = URL.createObjectURL(blob);
  const link = el('a');
  const base =
    String(report.id)
      .replace(/[\\/:*?"<>|]/g, '-')
      .slice(0, 90) || '班次结算';
  link.href = url;
  link.download = base + '-核账.json';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
function wfScopeOptions() {
  const values = state.view.shiftScopes || [];
  return values.length
    ? values
    : [...new Set((state.view.tasks || []).map((t) => t.scopeShiftId || '本班'))];
}
function wfReportDetail(r) {
  const rows = r.rows || [];
  const lines = rows.map((x) => [
    x.name,
    x.id,
    x.scopeShiftId || r.scopeShiftId || '原始批次',
    statusNames[x.status] || x.status,
    x.owner || '—',
    (x.staffIds || []).join('、') || '—',
    x.participantCount ?? '未统计',
    x.actualParticipantCount ?? '未统计',
    sum(x.gaps),
    x.nextAction || '—',
    x.nextAction ? x.nextOwner || x.owner || '待确认' : '—',
    x.nextDueAt ? timeText(x.nextDueAt) : '—'
  ]);
  const handovers = rows
    .filter((x) => x.handover?.execution)
    .map((x) =>
      el(
        'details',
        '',
        el('summary', '', x.name + ' · 执行交接'),
        handoverNotes(x.handover.execution)
      )
    );
  showDialog(
    '班次结算 · ' + r.id,
    grid([
      ['所属班次', r.scopeShiftId || '原始批次'],
      ['截止时刻', timeText(r.asOf)],
      ['经办账号', r.actor],
      ['作业总数', r.summary.total],
      ['参与人次', r.summary.participantCount ?? '未统计'],
      ['现场参与人次', r.summary.actualParticipantCount ?? '未统计'],
      ['尚缺名额', r.summary.gaps]
    ]),
    table(
      [
        '作业',
        '作业代号',
        '班次',
        '进度',
        '作业协调人',
        '当前人员代号',
        '正式参与人次',
        '现场参与人次',
        '缺额',
        '下一动作',
        '下一动作责任',
        '时限'
      ],
      lines
    ),
    ...handovers,
    actions(btn('导出本次核账', () => wfDownloadReport(r)))
  );
}

function wfTimeInputValue(control, stored) {
  if (localTime(stored) === control.value) return stored || null;
  return iso(control.value);
}

function wfSkillStatus(person) {
  return person.skillStatus || 'confirmed';
}

function wfSkillScope(skill) {
  if (!skill.flightNumbers) return '不限航班';
  return skill.flightNumbers.length ? skill.flightNumbers.join('、') : '未获航班授权';
}

function wfSkillEditor(initial) {
  const list = el('div', 'role-list');
  const empty = el('p', 'help', '当前没有岗位授权。');
  const entries = new Map();
  function add(prior = {}) {
    const role = input('text', prior.role || '');
    const start = input('datetime-local', localTime(prior.from));
    const finish = input('datetime-local', localTime(prior.to));
    const scope = opSelect(
      '适用航班范围',
      [
        ['all', '不限航班'],
        ['list', '仅限指定航班'],
        ['none', '未获航班授权']
      ],
      !prior.flightNumbers ? 'all' : prior.flightNumbers.length ? 'list' : 'none'
    );
    const numbers = input('text', (prior.flightNumbers || []).join('、'), false);
    const named = field('授权航班号', numbers, '多个航班号用顿号或逗号分隔。');
    function updateScope() {
      named.hidden = scope.value !== 'list';
      numbers.required = !named.hidden;
    }
    scope.addEventListener('change', updateScope);
    updateScope();
    const row = el(
      'div',
      'role-row',
      field('授权岗位名称', role),
      field('资格生效时刻（北京时间）', start),
      field('资格截止时刻（北京时间）', finish),
      field('适用航班范围', scope),
      named
    );
    row.append(
      btn(
        '移除这条岗位授权',
        () => {
          entries.delete(row);
          row.remove();
          empty.hidden = entries.size > 0;
        },
        'small'
      )
    );
    entries.set(row, () => {
      const grant = {
        ...prior,
        role: role.value.trim(),
        from: wfTimeInputValue(start, prior.from),
        to: wfTimeInputValue(finish, prior.to)
      };
      if (!grant.role || Date.parse(grant.from) >= Date.parse(grant.to)) {
        throw new Error('请检查岗位名称和资格有效期的起止。');
      }
      if (scope.value === 'all') delete grant.flightNumbers;
      else if (scope.value === 'none') grant.flightNumbers = [];
      else {
        grant.flightNumbers = [...new Set(numbers.value.split(/[、,，\s]+/u).filter(Boolean))];
        if (!grant.flightNumbers.length) throw new Error('请填写该授权适用的航班号。');
      }
      return grant;
    });
    list.append(row);
    empty.hidden = true;
  }
  initial.forEach(add);
  return {
    node: el(
      'section',
      'task-subsection',
      el('h3', '', '岗位授权'),
      list,
      empty,
      actions(btn('增加岗位授权', () => add(), 'small'))
    ),
    read: () => [...entries.values()].map((read) => read())
  };
}

function wfStaffForm(person) {
  const skillStatus = opSelect(
    '资格核实状态',
    [
      ['confirmed', '资格已核实'],
      ['unknown', '资格待核']
    ],
    wfSkillStatus(person)
  );
  const dutyStatus = opSelect(
    '可用时段核实状态',
    [
      ['confirmed', '可用时段已核实'],
      ['unknown', '可用时段待核']
    ],
    person.availabilityStatus || 'confirmed'
  );
  const start = input('datetime-local', localTime(person.availableFrom));
  const finish = input('datetime-local', localTime(person.availableTo));
  const priorAttendance = person.present == null ? 'unknown' : person.present ? 'yes' : 'no';
  const onDuty = opSelect(
    '当前出勤状态',
    [
      ...(priorAttendance === 'unknown' ? [['unknown', '到岗情况待核']] : []),
      ['yes', '在岗'],
      ['no', '不在岗']
    ],
    priorAttendance
  );
  function requireConfirmedTimes() {
    start.required = finish.required = dutyStatus.value === 'confirmed';
  }
  dutyStatus.addEventListener('change', requireConfirmedTimes);
  requireConfirmedTimes();
  const skills = wfSkillEditor(person.skills || []);
  const reason = area();
  const at = input('datetime-local', nowLocal());
  dialogForm(
    '调整人员条件',
    person.name + '（' + person.id + '）。提交后核对受影响的待开工作业与岗位缺额。',
    [
      field('资格核实状态', skillStatus),
      skills.node,
      field('可用时段核实状态', dutyStatus),
      field('人员可用起点（北京时间）', start),
      field('人员可用终点（北京时间）', finish),
      field('当前出勤状态', onDuty),
      field('条件调整依据', reason),
      field('调整生效时刻（北京时间）', at)
    ],
    () => {
      const changes = {};
      const grants = skills.read();
      if (JSON.stringify(grants) !== JSON.stringify(person.skills)) changes.skills = grants;
      // An explicitly confirmed empty list means known to have no authorisation.
      if (skillStatus.value !== wfSkillStatus(person) || changes.skills)
        changes.skillStatus = skillStatus.value;
      if (dutyStatus.value !== (person.availabilityStatus || 'confirmed'))
        changes.availabilityStatus = dutyStatus.value;
      if (start.value !== localTime(person.availableFrom)) changes.availableFrom = iso(start.value);
      if (finish.value !== localTime(person.availableTo)) changes.availableTo = iso(finish.value);
      if ((person.availableFrom && !start.value) || (person.availableTo && !finish.value))
        throw new Error('进入待核状态时保留上一次可用时段以备核对。');
      if (start.value && finish.value && finish.value <= start.value)
        throw new Error('可用终点应晚于起点。');
      if (onDuty.value !== priorAttendance) changes.present = onDuty.value === 'yes';
      if (!Object.keys(changes).length) throw new Error('请选择实际需要调整的人员条件。');
      return {
        type: 'reviseStaff',
        staffId: person.id,
        changes,
        reason: reason.value.trim(),
        at: iso(at.value)
      };
    },
    '保存人员条件',
    () => personDetail(person)
  );
}

function wfCancellationIncludes(flight, taskId) {
  const decision = flight?.cancellation;
  return Boolean(
    decision &&
      ['changed', 'shared', 'preserved'].some((key) => (decision[key] || []).includes(taskId))
  );
}
function wfFlightCancel(flight) {
  const related = state.view.tasks.filter((task) => flightIds(task).includes(flight.id));
  function impact(task) {
    if (terminal(task)) return '保留已结事项和实绩';
    if (task.status === 'closing') return '继续收尾，等待实际释放';
    if (
      flightIds(task).some(
        (id) => id !== flight.id && !wfCancellationIncludes(flightBy(id), task.id)
      )
    ) {
      return '另有有效航段，保留共用作业及分工';
    }
    if (task.status === 'planned') return '撤销未开工作业并释放原分工';
    return '转入撤销收尾，保留现场实绩及占用';
  }
  const reason = area();
  const at = input('datetime-local', nextMinute());
  dialogForm(
    '撤销本航段后续保障',
    [flight.number, flight.id, flight.date, dirName(flight.direction), flight.leg || '']
      .filter(Boolean)
      .join(' · '),
    [
      el('h3', '', '本航段涉及的作业'),
      table(
        ['作业', '作业代号', '进度', '本次处置'],
        related.map((t) => [t.name, t.id, statusNames[t.status] || t.status, impact(t)]),
        '该航段当前没有关联作业。'
      ),
      field('航段撤销依据', reason),
      field('航段决定时刻（北京时间）', at)
    ],
    () => ({
      type: 'cancelFlight',
      flightId: flight.id,
      reason: reason.value.trim(),
      at: iso(at.value)
    }),
    '确认撤销本航段后续保障'
  );
}

function wfTimeChangePreview(flight, time) {
  const content = el('div');
  const tasks = state.view.tasks.filter((t) => t.flightId === flight.id && t.status === 'planned');
  function update() {
    content.replaceChildren();
    if (!flight.scheduledAt || !time.value) return;
    const delta = Date.parse(iso(time.value)) - Date.parse(flight.scheduledAt);
    if (!delta || !tasks.length) return;
    content.append(
      el('h3', '', '待开工作业到位期限预览'),
      table(
        ['作业', '当前最晚到位', '改时后最晚到位'],
        tasks.map((t) => {
          const before = wfLimitsText(t, 'latestArrival', 'arrival');
          return [
            t.name,
            before,
            t.latestArrival
              ? timeText(new Date(Date.parse(t.latestArrival) + delta).toISOString())
              : before
          ];
        })
      )
    );
  }
  time.addEventListener('input', update);
  update();
  return content;
}

function wfHandoverEscalation(task) {
  const caseInfo = task.handoverEscalation;
  const pane = el(
    'section',
    'task-subsection',
    el('h3', '', '交接超时协调'),
    el('p', 'notice warn', '原执行人的可用时段已经结束，待接手的岗位仍需核实现场接续。'),
    grid([
      ['交出人员', staffName(caseInfo.fromStaffId)],
      ['拟接手', staffName(caseInfo.toStaffId)],
      ['原执行人可用截止', timeText(caseInfo.availableTo)],
      ['临时协调责任', caseInfo.temporaryOwner ? staffName(caseInfo.temporaryOwner) : '待指定'],
      ['下次核查', timeText(caseInfo.nextCheckAt)],
      ['协调依据', caseInfo.reason || '待登记']
    ])
  );
  if (supervisor())
    pane.append(actions(btn('指定临时协调人', () => wfCoordinatorForm(task), 'small')));
  return pane;
}

function wfCoordinatorForm(task) {
  const at = input('datetime-local', nowLocal());
  const next = input('datetime-local', localTime(task.handoverEscalation.nextCheckAt));
  const owner = opSelect('临时协调人', []);
  owner.required = true;
  const reason = area();
  function update() {
    const prior = owner.value;
    const begin = Date.parse(iso(at.value)),
      end = Date.parse(iso(next.value));
    const candidates = state.view.staff.filter((person) => {
      if (
        person.present !== true ||
        person.availabilityStatus === 'unknown' ||
        person.id === task.handoverEscalation.fromStaffId
      )
        return false;
      if (!Number.isFinite(begin) || !Number.isFinite(end) || end <= begin) return false;
      if (!(Date.parse(person.availableFrom) <= begin && Date.parse(person.availableTo) >= end))
        return false;
      return !(person.absences || []).some(
        (block) =>
          Date.parse(block.from) < end &&
          (!block.to || block.returnPending || Date.parse(block.to) > begin)
      );
    });
    owner.replaceChildren();
    owner.append(
      new Option(candidates.length ? '请选择核实在岗的人员' : '请核对时刻及可用人员', '')
    );
    for (const person of candidates)
      owner.append(new Option(person.name + '（' + person.id + '）', person.id));
    if (candidates.some((person) => person.id === prior)) owner.value = prior;
  }
  at.addEventListener('input', update);
  next.addEventListener('input', update);
  update();
  dialogForm(
    '指定临时协调人',
    task.name + ' · 指定协调责任后，原执行人保留现场占用，直至获授权的接手方确认。',
    [
      field('协调生效时刻（北京时间）', at),
      field('下次核查时刻（北京时间）', next),
      field('临时协调人', owner),
      field('临时协调依据', reason)
    ],
    () => ({
      type: 'coordinateHandover',
      taskId: task.id,
      owner: owner.value,
      reason: reason.value.trim(),
      nextCheckAt: iso(next.value),
      at: iso(at.value)
    }),
    '保存临时协调安排',
    () => taskDetail(task.id)
  );
}
