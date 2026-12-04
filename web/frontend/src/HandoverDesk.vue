<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted } from 'vue'
import { api, message, newKey, ApiError } from './api'
import { encodeTable, saveFile } from './airportFiles'
type Row = {
  slot: string
  task: string
  role: string
  flight: string
  stand: string
  arrive: string
  owner: string | null
  due: string | null
  reason: string | null
  offeredBy: string | null
  offeredTo: string | null
  person: string | null
  review: string | null
  overdue: boolean
}
type Sheet = {
  shift: string
  version: number
  asOf: string
  limited: boolean
  items: Row[]
}
type Receipt = {
  shift: string
  action: string
  version: number
  items: {
    slot: string
    beforeOwner: string
    owner: string
    offeredTo: string | null
  }[]
}
const props = defineProps<{ shift: string; actor: string }>()
const emit = defineEmits<{ open: [id: string] }>()
const sheet = ref<Sheet | null>(null),
  selection = ref<string[]>([]),
  view = ref('all'),
  query = ref(''),
  action = ref('OFFER')
const owner = ref(''),
  reason = ref(''),
  error = ref(''),
  busy = ref(false),
  saving = ref(false),
  page = ref(0)
const receipt = ref<Receipt | null>(null),
  expanded = ref(false)
const pending = ref<{ key: string; body: Record<string, unknown> } | null>(null)
const names: Record<string, string> = {
  OFFER: '提出移交',
  ACCEPT: '接收责任',
  WITHDRAW: '撤回移交',
}
let serial = 0
function possible(r: Row) {
  if (action.value === 'ACCEPT') return r.offeredTo === props.actor
  if (action.value === 'WITHDRAW')
    return (
      r.owner === props.actor && r.offeredBy === props.actor && !!r.offeredTo
    )
  return r.owner === props.actor && !r.offeredTo
}
const filtered = computed(() =>
  (sheet.value?.items || []).filter((r) => {
    if (view.value === 'mine' && r.owner !== props.actor) return false
    if (view.value === 'incoming' && r.offeredTo !== props.actor) return false
    if (view.value === 'unowned' && r.owner) return false
    if (view.value === 'late' && !r.overdue) return false
    if (view.value === 'actionable' && !possible(r)) return false
    return (
      !query.value ||
      [r.flight, r.stand, r.task, r.role, r.owner, r.offeredTo].some((x) =>
        x?.includes(query.value),
      )
    )
  }),
)
const shown = computed(() =>
  filtered.value.slice(page.value * 15, page.value * 15 + 15),
)
const selectedRows = computed(() =>
  (sheet.value?.items || []).filter((r) => selection.value.includes(r.slot)),
)
const maySend = computed(
  () =>
    selection.value.length > 0 &&
    reason.value.trim() &&
    (action.value !== 'OFFER' ||
      (owner.value.trim() && owner.value.trim() !== props.actor)) &&
    !busy.value &&
    !saving.value,
)
function clearSelected() {
  selection.value = []
  receipt.value = null
}
watch([action, view, query], () => {
  clearSelected()
  page.value = 0
})
watch(
  () => props.shift,
  () => {
    serial++
    sheet.value = null
    clearSelected()
    if (expanded.value) void refresh()
  },
)
watch(expanded, (open) => {
  if (open) void refresh()
})
onUnmounted(() => {
  serial++
})
async function refresh() {
  const id = ++serial
  busy.value = true
  error.value = ''
  selection.value = []
  page.value = 0
  try {
    const data = await api<Sheet>(
      'handover/register?' + new URLSearchParams({ shiftId: props.shift }),
    )
    if (id === serial) sheet.value = data
  } catch (err) {
    if (id === serial) {
      error.value = message(err)
      sheet.value = null
    }
  } finally {
    if (id === serial) busy.value = false
  }
}
function markPage() {
  const chosen = shown.value.filter(possible).map((r) => r.slot)
  const merged = [...new Set([...selection.value, ...chosen])]
  if (merged.length > 50) {
    error.value = '一次最多移交 50 项'
    return
  }
  selection.value = merged
}
function exportSheet() {
  if (!sheet.value) return
  const fields = [
    [
      '航班',
      '任务',
      '名额',
      '岗位',
      '机位',
      '最迟到位',
      '当前责任人',
      '回查时刻',
      '原因',
      '拟接班人',
      '复核事项',
    ],
  ]
  for (const r of filtered.value)
    fields.push([
      r.flight,
      r.task,
      r.slot,
      r.role,
      r.stand,
      r.arrive,
      r.owner || '',
      r.due || '',
      r.reason || '',
      r.offeredTo || '',
      r.review || '',
    ])
  saveFile('交班清单_' + sheet.value.shift + '.csv', encodeTable(fields, true))
}
function prepare() {
  if (!sheet.value || !maySend.value || pending.value) return
  const body: Record<string, unknown> = {
    shiftId: sheet.value.shift,
    expectedVersion: sheet.value.version,
    slots: [...selection.value],
    action: action.value,
    reason: reason.value.trim(),
  }
  if (action.value === 'OFFER') body.toOperator = owner.value.trim()
  pending.value = { key: newKey(), body }
  void submit()
}
async function submit() {
  const op = pending.value
  if (!op || saving.value) return
  saving.value = true
  error.value = ''
  try {
    receipt.value = await api<Receipt>('handover/batch', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': op.key,
      },
      body: JSON.stringify(op.body),
    })
    pending.value = null
    reason.value = ''
    await refresh()
  } catch (err) {
    error.value = message(err)
    if (
      err instanceof ApiError &&
      err.status >= 400 &&
      err.status < 500 &&
      err.status !== 408
    ) {
      pending.value = null
      selection.value = []
    }
  } finally {
    saving.value = false
  }
}
</script>
<template>
  <section class="card transfer-desk">
    <button :aria-expanded="expanded" @click="expanded = !expanded">
      本班缺额与交接
    </button>
    <template v-if="expanded">
      <p v-if="busy">正在清点…</p>
      <p role="alert" v-if="error">{{ error }}</p>
      <div class="actions">
        <button @click="refresh" :disabled="saving || busy">
          刷新责任清单
        </button>
        <button v-if="sheet" @click="exportSheet">导出筛选清单</button>
      </div>
      <template v-if="sheet">
        <p>
          班次 {{ sheet.shift }} · 读取时刻 {{ sheet.asOf }} ·
          {{ sheet.items.length }} 个待落实名额
        </p>
        <p v-if="sheet.limited">
          本页最多列出 500 个名额，优先列出与本账号相关的事项。
        </p>
        <fieldset :disabled="saving || !!pending">
          <legend>选择办理范围</legend>
          <div class="filters">
            <label
              >查看<select v-model="view">
                <option value="all">全部余项</option>
                <option value="mine">我负责的</option>
                <option value="incoming">待我接收</option>
                <option value="unowned">未指定责任人</option>
                <option value="late">回查已到期</option>
                <option value="actionable">本动作可办理</option>
              </select></label
            >
            <label
              >查找<input
                v-model.trim="query"
                type="search"
                placeholder="航班、岗位、机位、责任人"
            /></label>
            <label
              >交班动作<select v-model="action">
                <option v-for="(title, id) in names" :key="id" :value="id">
                  {{ title }}
                </option>
              </select></label
            >
          </div>
          <button @click="markPage">选择本页可办事项</button
          ><button @click="clearSelected">清除选择</button>
          <table>
            <thead>
              <tr>
                <th>选择</th>
                <th>航班 / 岗位</th>
                <th>跟办</th>
                <th>期限</th>
                <th>移交</th>
                <th>名额</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="r in shown" :key="r.slot">
                <td>
                  <input
                    type="checkbox"
                    v-model="selection"
                    :value="r.slot"
                    :disabled="
                      !possible(r) ||
                      (selection.length >= 50 && !selection.includes(r.slot))
                    "
                    :aria-label="r.slot"
                  />
                </td>
                <td>
                  {{ r.flight }} · {{ r.role
                  }}<small>{{ r.stand }} · {{ r.task }}</small>
                </td>
                <td>
                  {{ r.owner || '未指定'
                  }}<small>{{ r.reason || r.review || '待落实' }}</small>
                </td>
                <td>
                  {{ r.due || '待登记'
                  }}<small v-if="r.overdue">已到回查时刻</small>
                </td>
                <td>{{ r.offeredTo || '—' }}</td>
                <td><button @click="emit('open', r.task)">查看任务</button></td>
              </tr>
            </tbody>
          </table>
          <p v-if="!filtered.length">筛选范围内没有余项。</p>
          <div class="actions" v-if="filtered.length > 15">
            <button @click="page--" :disabled="page === 0">上一页</button>
            <span>第 {{ page + 1 }} 页</span
            ><button
              @click="page++"
              :disabled="(page + 1) * 15 >= filtered.length"
            >
              下一页
            </button>
          </div>
          <template v-if="selection.length"
            ><h3>{{ names[action] }} · {{ selection.length }} 项</h3>
            <details>
              <summary>逐项核对所选名额</summary>
              <ul>
                <li v-for="r in selectedRows" :key="r.slot">
                  {{ r.slot }} · {{ r.owner }}
                </li>
              </ul>
            </details>
            <label v-if="action === 'OFFER'"
              >接班账号<input v-model.trim="owner"
            /></label>
            <label
              >办理说明<input v-model.trim="reason" maxlength="250"
            /></label>
            <button class="primary" :disabled="!maySend" @click="prepare">
              确认{{ names[action] }}
            </button>
          </template>
        </fieldset>
        <p v-if="pending">
          请核实本次办理回执。<button :disabled="saving" @click="submit">
            按原操作核实
          </button>
        </p>
        <p v-if="receipt">
          已办理 {{ receipt.items.length }} 项 · {{ names[receipt.action] }} ·
          班次版本 {{ receipt.version }}
        </p>
      </template>
    </template>
  </section>
</template>
<style scoped>
.transfer-desk {
  margin-top: 14px;
  overflow: auto;
}
.transfer-desk fieldset {
  border: 1px solid #d4dfe1;
  margin: 10px 0;
}
.transfer-desk legend {
  font-weight: 600;
}
</style>
