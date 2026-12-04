<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue'
import HandoverDesk from './HandoverDesk.vue'
import LedgerCompare from './LedgerCompare.vue'
import DeliveryBoard from './DeliveryBoard.vue'
import CrewDay from './CrewDay.vue'
import FlightTrace from './FlightTrace.vue'
import ShiftPreview from './ShiftPreview.vue'
import ReadinessDesk from './ReadinessDesk.vue'
import CandidateCompare from './CandidateCompare.vue'
import JourneyDetails from './JourneyDetails.vue'
import {
  api,
  ApiError,
  displayTime as tm,
  encodeLogin,
  makeQuery,
  message,
  newKey,
  statusNames,
} from './api'
import type {
  User,
  Flight,
  Task,
  Detail,
  Candidate,
  Ledger,
  RecordRow,
  Page,
} from './api'
const user = ref<User | null>(null),
  account = ref(''),
  password = ref(''),
  authError = ref(''),
  authenticating = ref(false)
const navigation = computed(() => [
  ...([
    ['tasks', '任务分工'],
    ['flights', '航班动态'],
    ['review', '待核报文'],
    ['history', '确认记录'],
    ['ledger', '班次清点'],
  ] as const),
  ...(user.value?.canDispatch && !user.value.shift && !user.value.role
    ? ([
        ['readiness', '派工前核查'],
        ['crew', '人员日历'],
        ['delivery', '接入值守'],
      ] as const)
    : []),
])
const tab = ref<
  | 'tasks'
  | 'flights'
  | 'review'
  | 'history'
  | 'ledger'
  | 'readiness'
  | 'crew'
  | 'delivery'
>('tasks')
type IntakeIssue = {
  issueId: string
  flightId: string
  flightNo: string
  sourceVersion: number
  currentSourceVersion: number
  disposition: string
  reason: string
  receivedAt: string
  verifyFields: string
}
const intakeIssues = ref<IntakeIssue[]>([]),
  reviewFlight = ref('')
const flights = ref<Flight[]>([]),
  tasks = ref<Task[]>([]),
  history = ref<RecordRow[]>([]),
  ledger = ref<Ledger | null>(null)
const detail = ref<Detail | null>(null),
  candidates = ref<Candidate[]>([]),
  slotId = ref(''),
  personId = ref('')
const shift = ref(''),
  stand = ref(''),
  role = ref(''),
  showMissing = ref(false),
  flightDay = ref(''),
  direction = ref('')
const traceFlight = ref('')
const readinessEpoch = ref(0)
const dueOnly = ref(false)
const cursors = ref({ tasks: '', flights: '', history: '', review: '' })
const selectedSlot = computed(() =>
  detail.value?.slots.find((x) => x.slotId === slotId.value),
)
const note = ref(''),
  fault = ref(false),
  busy = ref(false),
  sending = ref(false)
const confirmReason = ref(''),
  owner = ref(''),
  dueAt = ref(''),
  handoff = ref(''),
  opsReason = ref(''),
  absenceStart = ref(''),
  absenceEnd = ref(''),
  available = ref(false)
const operationTitles: Record<string, string> = {
  follow: '缺额跟进',
  offer: '提出交接',
  accept: '接收交接',
  availability: '人员在岗变更',
}
const operation = ref(''),
  ledgerShift = ref('')
const snapshotId = ref(''),
  closingReason = ref('')
let listVersion = 0,
  detailVersion = 0,
  candidateVersion = 0
type Pending = {
  path: string
  body: Record<string, unknown>
  key: string
  description: string
}
const pending = ref<Pending | null>(null)
function pendingName() {
  return (
    'airport-dispatch-pending/' + user.value?.airport + '/' + user.value?.name
  )
}
function restorePending() {
  if (!user.value) return
  try {
    const value = sessionStorage.getItem(pendingName())
    pending.value = value ? (JSON.parse(value) as Pending) : null
  } catch {
    pending.value = null
  }
  if (pending.value) say('上一笔操作仍需核实，请查询原操作回执。', true)
}
function savePending(value: Pending | null) {
  pending.value = value
  try {
    if (value) sessionStorage.setItem(pendingName(), JSON.stringify(value))
    else sessionStorage.removeItem(pendingName())
  } catch {}
}
const busyWrite = computed(() => sending.value || !!pending.value)
function say(text: string, error = false) {
  note.value = text
  fault.value = error
}
function clearSession() {
  traceFlight.value = ''
  ++listVersion
  ++detailVersion
  ++candidateVersion
  user.value = null
  flights.value = []
  tasks.value = []
  history.value = []
  ledger.value = null
  detail.value = null
  candidates.value = []
  intakeIssues.value = []
  slotId.value = ''
  personId.value = ''
  tab.value = 'tasks'
  pending.value = null
  note.value = ''
}
async function login() {
  authenticating.value = true
  authError.value = ''
  try {
    user.value = await api<User>('session', {
      method: 'POST',
      headers: { Authorization: encodeLogin(account.value, password.value) },
    })
    password.value = ''
    restorePending()
    await load()
  } catch (e) {
    authError.value = message(e)
  } finally {
    authenticating.value = false
  }
}
async function logout() {
  try {
    await api('session', { method: 'DELETE' })
    clearSession()
  } catch (e) {
    say(message(e), true)
  }
}
function expired() {
  clearSession()
}
onMounted(async () => {
  window.addEventListener('dispatch-session-expired', expired)
  try {
    user.value = await api<User>('me')
    restorePending()
    await load()
  } catch {}
})
onUnmounted(() =>
  window.removeEventListener('dispatch-session-expired', expired),
)
async function load(more = false) {
  const gen = ++listVersion,
    mode = tab.value
  if (!user.value) return
  busy.value = true
  try {
    if (mode === 'readiness' || mode === 'crew' || mode === 'delivery') {
      readinessEpoch.value++
      return
    }
    if (mode === 'tasks') {
      const page = await api<Page<Task>>(
        'tasks' +
          makeQuery({
            shiftId: shift.value,
            stand: stand.value,
            role: role.value,
            missing: showMissing.value ? 'true' : '',
            dueOnly: dueOnly.value ? 'true' : '',
            cursor: more ? cursors.value.tasks : '',
          }),
      )
      if (gen !== listVersion) return
      tasks.value = more ? [...tasks.value, ...page.items] : page.items
      cursors.value.tasks = page.nextCursor || ''
      if (!more) {
        const active =
          tasks.value.find((t) => t.taskId === detail.value?.taskId) ||
          tasks.value[0]
        if (active) await openTask(active.taskId)
        else {
          ++detailVersion
          ++candidateVersion
          detail.value = null
          candidates.value = []
          slotId.value = ''
        }
      }
    } else if (mode === 'flights') {
      const page = await api<Page<Flight>>(
        'flights' +
          makeQuery({
            operationDate: flightDay.value,
            direction: direction.value,
            cursor: more ? cursors.value.flights : '',
          }),
      )
      if (gen !== listVersion) return
      flights.value = more ? [...flights.value, ...page.items] : page.items
      cursors.value.flights = page.nextCursor || ''
    } else if (mode === 'review') {
      const page = await api<Page<IntakeIssue>>(
        'intake-review' +
          makeQuery({
            flightId: reviewFlight.value,
            cursor: more ? cursors.value.review : '',
          }),
      )
      if (gen !== listVersion) return
      intakeIssues.value = more
        ? [...intakeIssues.value, ...page.items]
        : page.items
      cursors.value.review = page.nextCursor || ''
    } else if (mode === 'history') {
      const page = await api<Page<RecordRow>>(
        'history' +
          makeQuery({
            shiftId: shift.value,
            cursor: more ? cursors.value.history : '',
          }),
      )
      if (gen !== listVersion) return
      history.value = more ? [...history.value, ...page.items] : page.items
      cursors.value.history = page.nextCursor || ''
    } else if (ledgerShift.value) {
      const result = await api<Ledger>(
        'ledger' +
          makeQuery({
            shiftId: ledgerShift.value,
            snapshotId: snapshotId.value.trim(),
          }),
      )
      if (gen === listVersion) ledger.value = result
    } else ledger.value = null
  } catch (e) {
    if (gen !== listVersion) return
    if (more && e instanceof ApiError && e.status === 409) {
      say(message(e))
      await load()
      return
    }
    say(message(e), true)
  } finally {
    if (gen === listVersion) busy.value = false
  }
}
async function openTask(id: string) {
  const n = ++detailVersion,
    previous = slotId.value,
    old = detail.value?.taskId
  ++candidateVersion
  detail.value = null
  candidates.value = []
  personId.value = ''
  if (id !== old) {
    operation.value = ''
    confirmReason.value = ''
    opsReason.value = ''
  }
  try {
    const d = await api<Detail>('tasks/' + encodeURIComponent(id))
    if (n !== detailVersion) return
    detail.value = d
    slotId.value = d.slots.some((x) => x.slotId === previous)
      ? previous
      : d.slots[0]?.slotId || ''
    await loadCandidates()
  } catch (e) {
    if (n === detailVersion) say(message(e), true)
  }
}
async function loadCandidates() {
  const n = ++candidateVersion
  personId.value = ''
  candidates.value = []
  if (
    !detail.value ||
    !slotId.value ||
    !user.value?.canDispatch ||
    detail.value.status === 'CANCELLED'
  )
    return
  try {
    const result = await api<{
      items: Candidate[]
      taskVersion: number
      slotVersion: number
    }>(
      'tasks/' +
        encodeURIComponent(detail.value.taskId) +
        '/candidates' +
        makeQuery({ slotId: slotId.value }),
    )
    if (n !== candidateVersion) return
    if (
      result.taskVersion !== detail.value?.taskVersion ||
      result.slotVersion !== selectedSlot.value?.slotVersion
    ) {
      say('名额信息已更新，请刷新后再选择。', true)
      return
    }
    candidates.value = result.items
    personId.value =
      (
        result.items.find(
          (x) => x.eligible && x.personId !== selectedSlot.value?.personId,
        ) || result.items.find((x) => x.eligible)
      )?.personId || ''
  } catch (e) {
    if (n === candidateVersion) say(message(e), true)
  }
}
async function openTrace(id: string) {
  traceFlight.value = id
  await changeTab('flights')
}
async function openRelatedTask(id: string) {
  await changeTab('tasks')
  await openTask(id)
}
async function openProposal(row: {
  seat: { taskId: string; slotId: string }
  person: { personId: string } | null
}) {
  await changeTab('tasks')
  await openTask(row.seat.taskId)
  if (!detail.value?.slots.some((s) => s.slotId === row.seat.slotId)) return
  slotId.value = row.seat.slotId
  await loadCandidates()
  if (
    row.person &&
    candidates.value.some(
      (p) => p.eligible && p.personId === row.person?.personId,
    )
  ) {
    personId.value = row.person.personId
  }
}
async function changeTab(t: typeof tab.value) {
  tab.value = t
  note.value = ''
  operation.value = ''
  if (t === 'ledger' && !ledgerShift.value)
    ledgerShift.value = shift.value || detail.value?.shiftId || ''
  await load()
}
async function transmit(command: Pending) {
  sending.value = true
  savePending(command)
  try {
    const receipt = await api<{ snapshotId?: string }>(command.path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': command.key,
      },
      body: JSON.stringify(command.body),
    })
    if (command.path === 'ledger/close' && receipt.snapshotId) {
      snapshotId.value = receipt.snapshotId
      closingReason.value = ''
    }
    savePending(null)
    operation.value = ''
    confirmReason.value = ''
    opsReason.value = ''
    await load()
    say(command.description + '，已收到引擎回执。')
  } catch (e) {
    if (e instanceof ApiError && e.status > 0 && e.status < 500) {
      if (user.value) savePending(null)
      await load()
      say(message(e), true)
    } else {
      say('回执待核。请点击「核实原操作」重送同一笔请求。', true)
    }
  } finally {
    sending.value = false
  }
}
function send(
  path: string,
  body: Record<string, unknown>,
  description: string,
) {
  if (!user.value?.canDispatch || busyWrite.value) return
  return transmit({ path, body, key: newKey(), description })
}
function confirm() {
  const t = detail.value,
    s = selectedSlot.value
  if (!t || !s || !personId.value) return
  if (s.personId && !confirmReason.value.trim()) {
    say('换派须填写原因。', true)
    return
  }
  return send(
    'assignments/confirm',
    {
      taskId: t.taskId,
      slotId: s.slotId,
      personId: personId.value,
      expectedTaskVersion: t.taskVersion,
      expectedSlotVersion: s.slotVersion,
      reason: confirmReason.value.trim() || '调度员确认保障人员',
    },
    '分工已生效',
  )
}
function utcInput(v: string) {
  if (!v) throw new Error('请填写 UTC 日期时间')
  return new Date(v + 'Z').toISOString()
}
function submitOperation() {
  const s = selectedSlot.value
  if (!s) return
  try {
    const reason = opsReason.value.trim()
    if (!reason) throw new Error('请填写办理原因')
    switch (operation.value) {
      case 'follow':
        if (!owner.value.trim()) throw new Error('请填写跟进人账号')
        return send(
          'gaps/followup',
          {
            slotId: s.slotId,
            owner: owner.value.trim(),
            dueAt: utcInput(dueAt.value),
            reason,
          },
          '缺额跟进已登记',
        )
      case 'offer':
        if (!handoff.value.trim()) throw new Error('请填写接班人账号')
        return send(
          'handover/offer',
          { slotId: s.slotId, toOperator: handoff.value.trim(), reason },
          '交接已提出',
        )
      case 'accept':
        return send(
          'handover/accept',
          { slotId: s.slotId, reason },
          '交接已接收',
        )
      case 'availability':
        if (!personId.value) throw new Error('请选择人员')
        return send(
          'availability',
          {
            personId: personId.value,
            startAt: utcInput(absenceStart.value),
            endAt: utcInput(absenceEnd.value),
            available: available.value,
            reason,
          },
          '人员在岗记录已更新',
        )
    }
  } catch (e) {
    say(message(e), true)
  }
}
function label(v: string) {
  return statusNames[v] || v
}
</script>

<template>
  <main v-if="!user" class="signin">
    <form class="login" @submit.prevent="login">
      <div class="eyebrow">GROUND OPERATIONS</div>
      <h1>地勤保障调度席</h1>
      <p>使用当班账号登录</p>
      <label
        >账号<input
          data-testid="login-user"
          v-model.trim="account"
          required
          autocomplete="username"
      /></label>
      <label
        >口令<input
          data-testid="login-password"
          v-model="password"
          required
          type="password"
          autocomplete="current-password"
      /></label>
      <p v-if="authError" class="error" role="alert">{{ authError }}</p>
      <button
        data-testid="login-submit"
        class="primary"
        :disabled="authenticating"
      >
        {{ authenticating ? '登录中…' : '登录调度席' }}
      </button>
    </form>
  </main>
  <div v-else class="workspace">
    <header class="mast">
      <div class="brand">
        <i>✈</i>
        <div>
          <small>GROUND OPERATIONS</small><strong>地勤保障调度席</strong>
        </div>
      </div>
      <div class="operator">
        {{ user.airport }} 航站 · {{ user.name
        }}<span>{{ user.canDispatch ? '调度席' : '只读席' }}</span
        ><button class="ghost" @click="logout">退出</button>
      </div>
    </header>
    <nav>
      <button
        v-for="[k, v] in navigation"
        :key="k"
        :class="{ active: tab === k }"
        @click="changeTab(k)"
      >
        {{ v }}
      </button>
    </nav>
    <main class="board">
      <div class="page-title">
        <div>
          <span class="eyebrow">{{ user.airport }} / OPERATIONS</span>
          <h1>
            {{
              {
                tasks: '任务分工',
                flights: '航班动态',
                review: '待核报文',
                history: '确认记录',
                ledger: '班次清点',
                readiness: '派工前核查',
                crew: '人员日历',
                delivery: '接入值守',
              }[tab]
            }}
          </h1>
        </div>
        <div class="actions">
          <span class="muted">时区 UTC</span
          ><button @click="load()" :disabled="busy || sending">刷新</button>
        </div>
      </div>
      <div
        v-if="note || pending"
        data-testid="notice"
        role="status"
        :class="['notice', { error: fault }]"
      >
        {{ note }}
        <button v-if="pending" @click="transmit(pending)" :disabled="sending">
          核实原操作
        </button>
      </div>
      <template v-if="tab === 'tasks'"
        ><form class="filters" @submit.prevent="load()">
          <label
            >班次<input v-model.trim="shift" placeholder="全部班次" /></label
          ><label
            >机位<input v-model.trim="stand" placeholder="全部机位"
          /></label>
          <label>岗位<input v-model.trim="role" placeholder="全部岗位" /></label
          ><label class="inline"
            ><input v-model="showMissing" type="checkbox" />仅缺额</label
          ><label class="inline"
            ><input v-model="dueOnly" type="checkbox" />已到回查时间</label
          ><button>筛选</button>
        </form>
        <div class="split">
          <section class="card">
            <h2>保障任务</h2>
            <div class="scroll">
              <table>
                <thead>
                  <tr>
                    <th>航班 / 作业</th>
                    <th>开始</th>
                    <th>机位</th>
                    <th>已派 / 应派</th>
                  </tr>
                </thead>
                <tbody>
                  <tr
                    v-for="t in tasks"
                    :key="t.taskId"
                    data-testid="task-row"
                    :data-task-id="t.taskId"
                    :class="{ selected: detail?.taskId === t.taskId }"
                    @click="openTask(t.taskId)"
                  >
                    <td>
                      <button
                        class="table-link"
                        @click.stop="openTask(t.taskId)"
                      >
                        {{ t.flightNo }}</button
                      ><small>{{ t.templateId }} · {{ label(t.status) }}</small>
                    </td>
                    <td>{{ tm(t.startAt) }}</td>
                    <td>{{ t.stand || '待定' }}</td>
                    <td>
                      <span :class="t.missing ? 'pill amber' : 'pill'"
                        >{{ t.assigned }} / {{ t.required }}</span
                      >
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            <div v-if="!tasks.length" class="empty">暂无符合条件的保障任务</div>
            <button v-if="cursors.tasks" @click="load(true)" :disabled="busy">
              下一页
            </button>
          </section>
          <section class="card detail" v-if="detail">
            <div class="detail-heading">
              <h2>{{ detail.flightNo }} · {{ detail.templateId }}</h2>
              <span class="pill">{{ label(detail.status) }}</span>
            </div>
            <div class="metrics">
              <div>
                <small>保障时段</small
                ><b>{{ tm(detail.startAt) }} – {{ tm(detail.endAt) }}</b>
              </div>
              <div>
                <small>到位时限</small><b>{{ tm(detail.arriveBy) }}</b>
              </div>
              <div>
                <small>前序作业</small><b>{{ detail.predecessor || '无' }}</b>
              </div>
            </div>
            <p
              v-if="detail.currentRevision !== detail.flightRevision"
              class="warning"
            >
              航班动态已更新，等待重算。当前分工仍可查阅。
            </p>
            <label
              >岗位名额<select
                data-testid="slot-select"
                v-model="slotId"
                @change="loadCandidates"
              >
                <option
                  v-for="s in detail.slots"
                  :key="s.slotId"
                  :value="s.slotId"
                >
                  {{ s.roleId }} · {{ s.slotNo }} —
                  {{ s.personName || '待定派' }}
                </option>
              </select></label
            >
            <template v-if="selectedSlot"
              ><div class="summary">
                <b>{{
                  selectedSlot.reviewReason
                    ? '原分工待复核 · ' + selectedSlot.personName
                    : selectedSlot.personName
                      ? '已确认 · ' + selectedSlot.personName
                      : '待定派'
                }}</b
                ><small v-if="selectedSlot.personId"
                  >{{ selectedSlot.operatorId }} 确认于
                  {{ tm(selectedSlot.confirmedAt, true) }}</small
                >
                <small v-if="selectedSlot.reviewReason">{{
                  selectedSlot.reviewReason
                }}</small
                ><small v-if="selectedSlot.owner"
                  >跟进人 {{ selectedSlot.owner }} · 回查
                  {{ tm(selectedSlot.dueAt, true) }} ·
                  {{ selectedSlot.followupReason }}</small
                >
                <small v-if="selectedSlot.offeredTo"
                  >待 {{ selectedSlot.offeredTo }} 接班</small
                >
              </div>
              <template v-if="user.canDispatch && detail.status !== 'CANCELLED'"
                ><label
                  >保障人员<select
                    v-model="personId"
                    data-testid="person-select"
                  >
                    <option value="">选择人员</option>
                    <option
                      v-for="p in candidates"
                      :key="p.personId"
                      :value="p.personId"
                    >
                      {{ p.personName }} · {{ p.eligible ? '可选' : '受限' }}
                    </option>
                  </select></label
                >
                <div class="candidate-list">
                  <div v-for="p in candidates" :key="p.personId">
                    <b>{{ p.personName }}</b
                    ><span :class="p.eligible ? 'ok' : 'muted'">{{
                      p.reason || (p.eligible ? '符合当前规则' : '条件未满足')
                    }}</span>
                  </div>
                </div>
                <CandidateCompare
                  v-if="
                    user.canDispatch &&
                    !user.shift &&
                    !user.role &&
                    selectedSlot
                  "
                  :task="detail.taskId"
                  :slot="selectedSlot.slotId"
                  :selected="personId"
                  :options="candidates"
                  :task-version="detail.taskVersion"
                  :slot-version="selectedSlot.slotVersion"
                />
                <JourneyDetails
                  :person="candidates.find((p) => p.personId === personId)"
                />
                <label
                  >{{ selectedSlot.personId ? '换派原因' : '确认备注'
                  }}<input
                    v-model="confirmReason"
                    maxlength="200"
                    placeholder="填写本次决定的依据"
                /></label>
                <button
                  data-testid="confirm-assignment"
                  class="primary"
                  :disabled="
                    busyWrite ||
                    !candidates.find((p) => p.personId === personId)
                      ?.eligible ||
                    (!selectedSlot.reviewReason &&
                      selectedSlot.personId === personId) ||
                    detail.currentRevision !== detail.flightRevision
                  "
                  @click="confirm"
                >
                  {{
                    selectedSlot.reviewReason &&
                    selectedSlot.personId === personId
                      ? '复核确认'
                      : selectedSlot.personId
                        ? '确认换派'
                        : '确认分工'
                  }}
                </button>
                <div class="secondary">
                  <button
                    v-if="!selectedSlot.personId || selectedSlot.reviewReason"
                    @click="operation = 'follow'"
                  >
                    缺额跟进</button
                  ><button
                    v-if="selectedSlot.owner === user.name"
                    @click="operation = 'offer'"
                  >
                    交给接班人</button
                  ><button
                    v-if="selectedSlot.offeredTo === user.name"
                    @click="operation = 'accept'"
                  >
                    接收交接</button
                  ><button
                    v-if="!user.shift && !user.role"
                    @click="operation = 'availability'"
                  >
                    人员在岗变更
                  </button>
                </div>
                <form
                  v-if="operation"
                  class="op-form"
                  @submit.prevent="submitOperation"
                >
                  <h3>{{ operationTitles[operation] }}</h3>
                  <template v-if="operation === 'follow'"
                    ><label
                      >跟进人账号<input v-model.trim="owner" required /></label
                    ><label
                      >回查时间（UTC）<input
                        v-model="dueAt"
                        type="datetime-local"
                        required /></label
                  ></template>
                  <label v-if="operation === 'offer'"
                    >接班人账号<input v-model.trim="handoff" required
                  /></label>
                  <template v-if="operation === 'availability'"
                    ><p>
                      对象：{{
                        candidates.find((p) => p.personId === personId)
                          ?.personName || '请先选择人员'
                      }}
                    </p>
                    <label
                      >开始（UTC）<input
                        v-model="absenceStart"
                        type="datetime-local"
                        required /></label
                    ><label
                      >结束（UTC）<input
                        v-model="absenceEnd"
                        type="datetime-local"
                        required /></label
                    ><label class="inline"
                      ><input
                        type="checkbox"
                        v-model="available"
                      />恢复该时段在岗</label
                    ></template
                  >
                  <label
                    >办理原因<input
                      v-model.trim="opsReason"
                      maxlength="200"
                      required
                  /></label>
                  <div class="actions">
                    <button class="primary" :disabled="busyWrite">提交</button
                    ><button type="button" @click="operation = ''">收起</button>
                  </div>
                </form>
              </template></template
            >
          </section>
          <section v-else class="card empty">选择任务查看分工</section>
        </div></template
      >
      <template v-if="tab === 'flights'"
        ><form class="filters" @submit.prevent="load()">
          <label>运行日<input v-model="flightDay" type="date" /></label
          ><label
            >方向<select v-model="direction">
              <option value="">全部</option>
              <option value="ARR">进港</option>
              <option value="DEP">出港</option>
            </select></label
          ><button>筛选</button>
        </form>
        <section class="card">
          <table>
            <thead>
              <tr>
                <th>航班</th>
                <th>方向 / 机位</th>
                <th>计划时刻</th>
                <th>最新预计</th>
                <th>状态</th>
                <th>生成进度</th>
                <th v-if="user.canDispatch && !user.role && !user.shift">
                  修订
                </th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="f in flights"
                :key="f.flightId"
                data-testid="flight-row"
              >
                <td>
                  <b>{{ f.flightNo }}</b
                  ><small>{{ f.flightId }}</small>
                </td>
                <td>{{ label(f.direction) }} / {{ f.stand || '待定' }}</td>
                <td>{{ tm(f.scheduledAt, true) }}</td>
                <td>{{ tm(f.estimatedAt, true) }}</td>
                <td>{{ label(f.status) }}</td>
                <td>
                  {{ f.revision === f.appliedRevision ? '已处理' : '等待生成' }}
                  · {{ f.appliedRevision }} / {{ f.revision }}
                </td>
                <td v-if="user.canDispatch && !user.role && !user.shift">
                  <button @click="traceFlight = f.flightId">修订明细</button>
                </td>
              </tr>
            </tbody>
          </table>
          <div v-if="!flights.length" class="empty">暂无航班动态</div>
          <button v-if="cursors.flights" @click="load(true)">下一页</button>
        </section></template
      >
      <template v-if="tab === 'review'"
        ><form class="filters" @submit.prevent="load()">
          <label
            >航段标识<input
              v-model.trim="reviewFlight"
              placeholder="全部可见航段" /></label
          ><button>查询</button>
        </form>
        <section class="card">
          <table>
            <thead>
              <tr>
                <th>接收时间</th>
                <th>航班 / 航段</th>
                <th>报文 / 当前源版本</th>
                <th>状态</th>
                <th>需核实的信息</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="i in intakeIssues"
                :key="i.issueId"
                data-testid="intake-review-row"
              >
                <td>{{ tm(i.receivedAt, true) }}</td>
                <td>
                  {{ i.flightNo }}<small>{{ i.flightId }}</small>
                </td>
                <td>{{ i.sourceVersion }} / {{ i.currentSourceVersion }}</td>
                <td>
                  <span class="pill amber">{{
                    i.disposition === 'WAITING' ? '等待前序' : '待辨认'
                  }}</span>
                </td>
                <td>
                  {{ i.reason }}<small>{{ i.verifyFields }}</small>
                </td>
              </tr>
            </tbody>
          </table>
          <div v-if="!intakeIssues.length" class="empty">
            当前范围没有待核报文
          </div>
          <button v-if="cursors.review" @click="load(true)">下一页</button>
        </section></template
      >
      <template v-if="tab === 'history'"
        ><form class="filters" @submit.prevent="load()">
          <label
            >班次<input v-model.trim="shift" placeholder="全部班次" /></label
          ><button>查询</button>
        </form>
        <section class="card">
          <table>
            <thead>
              <tr>
                <th>决定时间</th>
                <th>航班 · 岗位</th>
                <th>决定</th>
                <th>人员</th>
                <th>操作人</th>
                <th>原因</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="h in history"
                :key="h.decisionId"
                data-testid="history-row"
              >
                <td>{{ tm(h.decidedAt, true) }}</td>
                <td>{{ h.flightNo }} · {{ h.roleId }}</td>
                <td>{{ label(h.action) }}</td>
                <td>
                  {{ h.personName || h.personId || '—'
                  }}<small v-if="h.oldPersonId">原 {{ h.oldPersonId }}</small>
                </td>
                <td>{{ h.operatorId }}</td>
                <td>{{ h.reason }}</td>
              </tr>
            </tbody>
          </table>
          <div v-if="!history.length" class="empty">尚无正式分工决定</div>
          <button v-if="cursors.history" @click="load(true)">下一页</button>
        </section></template
      >
      <template v-if="tab === 'ledger'"
        ><form class="filters" @submit.prevent="load()">
          <label>班次<input v-model.trim="ledgerShift" required /></label
          ><label v-if="user.canDispatch && !user.role"
            >班末记录编号<input
              v-model.trim="snapshotId"
              placeholder="留空查看当前分工" /></label
          ><button>清点</button>
        </form>
        <section class="card" v-if="ledger">
          <h2>{{ ledger.shiftId }} 分工清单</h2>
          <div class="metrics">
            <div>
              <small>应派</small><b>{{ ledger.required }}</b>
            </div>
            <div>
              <small>已确认</small><b>{{ ledger.assigned }}</b>
            </div>
            <div>
              <small>缺额</small><b>{{ ledger.missing }}</b>
            </div>
          </div>
          <table>
            <thead>
              <tr>
                <th>岗位</th>
                <th>应派</th>
                <th>已派</th>
                <th>缺额</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="r in ledger.byRole" :key="r.roleId">
                <td>{{ r.roleId }}</td>
                <td>{{ r.required }}</td>
                <td>{{ r.assigned }}</td>
                <td>{{ r.missing }}</td>
              </tr>
            </tbody>
          </table>
          <div v-if="ledger.snapshotId">
            <p class="summary">
              班末记录 {{ ledger.snapshotId }} · {{ ledger.operatorId }} ·
              {{ tm(ledger.recordedAt, true) }}
            </p>
            <table v-if="ledger.seats?.length">
              <thead>
                <tr>
                  <th>名额</th>
                  <th>人员</th>
                  <th>状态</th>
                  <th>跟进 / 交接</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="s in ledger.seats" :key="s.slotId">
                  <td>{{ s.slotId }}</td>
                  <td>{{ s.personId || '—' }}</td>
                  <td>{{ s.reviewReason || label(s.taskStatus) }}</td>
                  <td>
                    {{ s.followupOwner || '—'
                    }}<span v-if="s.offeredTo"> → {{ s.offeredTo }}</span>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <form
            v-else-if="user.canDispatch && !user.role"
            class="filters"
            @submit.prevent="
              send(
                'ledger/close',
                { shiftId: ledger.shiftId, reason: closingReason },
                '班末清点已保存',
              )
            "
          >
            <label
              >班末清点说明<input
                v-model.trim="closingReason"
                required
                maxlength="200" /></label
            ><button :disabled="busyWrite">保存班末清点</button>
          </form>
        </section></template
      >
      <HandoverDesk
        v-if="tab === 'ledger' && user.canDispatch && !user.role && ledgerShift"
        :shift="ledgerShift"
        :actor="user.name"
        @open="openRelatedTask"
      />
      <LedgerCompare
        v-if="tab === 'ledger' && user.canDispatch && !user.role && ledgerShift"
        :shift="ledgerShift"
        :epoch="readinessEpoch"
        @open="openRelatedTask"
      />
      <ShiftPreview
        v-if="tab === 'ledger' && user.canDispatch && !user.role && ledgerShift"
        :shift="ledgerShift"
        @open="openProposal"
      />
      <DeliveryBoard
        v-if="tab === 'delivery'"
        :epoch="readinessEpoch"
        @flight="openTrace"
      />
      <CrewDay
        v-if="tab === 'crew'"
        :epoch="readinessEpoch"
        @open="openRelatedTask"
      />
      <FlightTrace
        v-if="tab === 'flights' && traceFlight"
        :flight="traceFlight"
        @close="traceFlight = ''"
        @open="openRelatedTask"
      />
      <ReadinessDesk v-if="tab === 'readiness'" :epoch="readinessEpoch" />
    </main>
  </div>
</template>
