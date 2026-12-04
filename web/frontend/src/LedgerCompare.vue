<script setup lang="ts">
import { ref, watch, computed, onUnmounted } from 'vue'
import { api, message, statusNames } from './api'
import { encodeTable, saveFile } from './airportFiles'
type Counts = { required: number; assigned: number; missing: number }
type Field = {
  field: string
  label: string
  before: string | null
  after: string | null
}
type Row = {
  slot: string
  task: string
  role: string
  kinds: string[]
  changes: Field[]
}
type Result = {
  shift: string
  from: string
  to: string | null
  before: Counts
  after: Counts
  roles: { role: string; before: Counts; after: Counts; delta: Counts }[]
  unchanged: number
  changed: number
  counts: Record<string, number>
  rows: Row[]
  historicalFieldsUnavailable: string[]
}
type Entry = { id: string; operator: string; recorded: string }
const props = defineProps<{ shift: string; epoch: number }>()
const emit = defineEmits<{ open: [id: string] }>()
const from = ref(''),
  to = ref(''),
  list = ref<Entry[]>([]),
  data = ref<Result | null>(null),
  error = ref(''),
  busy = ref(false)
const filter = ref(''),
  role = ref(''),
  query = ref(''),
  page = ref(0),
  expanded = ref(false)
const names: Record<string, string> = {
  NEW_SEAT: '新增名额',
  LEFT_SHIFT: '离开本班',
  CANCELLED: '作业撤销',
  REACTIVATED: '作业恢复',
  FILLED: '空缺补派',
  RELEASED: '已派释放',
  REPLACED: '换人',
  RECONFIRMED: '原人重确认',
  REVIEW_REQUIRED: '转入复核',
  REVIEW_CLEARED: '解除复核',
  FOLLOWUP: '跟办变化',
  HANDOVER: '交班变化',
  RESCHEDULED: '时间调整',
  MOVED: '机位调整',
  OTHER: '其他变化',
}
const rows = computed(() =>
  (data.value?.rows || []).filter(
    (r) =>
      (!filter.value || r.kinds.includes(filter.value)) &&
      (!role.value || r.role === role.value) &&
      (!query.value ||
        r.slot.includes(query.value) ||
        r.task.includes(query.value)),
  ),
)
const visible = computed(() =>
  rows.value.slice(page.value * 15, page.value * 15 + 15),
)
let serial = 0
watch([role, filter, query], () => (page.value = 0))
watch([from, to], () => {
  serial++
  data.value = null
  busy.value = false
})
watch([() => props.shift, () => props.epoch], () => {
  from.value = ''
  to.value = ''
  list.value = []
  data.value = null
  if (expanded.value) void catalog()
})
watch(expanded, (enabled) => {
  if (enabled) void catalog()
})
onUnmounted(() => {
  serial++
})
async function catalog() {
  const id = ++serial
  error.value = ''
  busy.value = true
  try {
    const result = await api<Entry[]>(
      'ledger/snapshots?' + new URLSearchParams({ shiftId: props.shift }),
    )
    if (id !== serial) return
    list.value = result
    if (result.length) from.value = result[0].id
  } catch (e) {
    if (id === serial) error.value = message(e)
  } finally {
    if (id === serial) busy.value = false
  }
}
async function compare() {
  if (!from.value) return
  const id = ++serial
  busy.value = true
  error.value = ''
  data.value = null
  page.value = 0
  try {
    const p = new URLSearchParams({ shiftId: props.shift, from: from.value })
    if (to.value) p.set('to', to.value)
    const result = await api<Result>('ledger/compare?' + p)
    if (id === serial) data.value = result
  } catch (e) {
    if (id === serial) error.value = message(e)
  } finally {
    if (id === serial) busy.value = false
  }
}
function signed(value: number) {
  return value > 0 ? '+' + value : String(value)
}
function text(value: string | null) {
  return value === null ? '—' : statusNames[value] || value
}
function download() {
  if (!data.value) return
  const result = data.value
  const records = [
    [
      '班次',
      '基准记录',
      '对照记录',
      '名额',
      '岗位',
      '变化类别',
      '字段',
      '基准值',
      '对照值',
    ],
  ]
  for (const row of rows.value) {
    for (const change of row.changes) {
      records.push([
        result.shift,
        result.from,
        result.to || '当前',
        row.slot,
        row.role,
        row.kinds.map((k) => names[k]).join(' / '),
        change.label,
        change.before || '',
        change.after || '',
      ])
    }
  }
  saveFile('班次差异_' + result.shift + '.csv', encodeTable(records, true))
}
</script>
<template>
  <section class="card compare">
    <button @click="expanded = !expanded" :aria-expanded="expanded">
      比较班末清点
    </button>
    <template v-if="expanded">
      <form class="filters" @submit.prevent="compare">
        <label
          >基准记录<select v-model="from">
            <option value="">选择已保存的记录</option>
            <option v-for="s in list" :key="s.id" :value="s.id">
              {{ s.recorded }} · {{ s.operator }}
            </option>
          </select></label
        >
        <label
          >对照记录<select v-model="to">
            <option value="">当前分工</option>
            <option v-for="s in list" :key="s.id" :value="s.id">
              {{ s.recorded }} · {{ s.operator }}
            </option>
          </select></label
        >
        <button :disabled="busy || !from" class="primary">逐名额比较</button
        ><button type="button" @click="catalog">刷新记录</button>
      </form>
      <p v-if="!list.length && !busy && !error">
        本班暂无已保存的清点记录。可在班次清点中保存。
      </p>
      <p v-if="busy">正在读取…</p>
      <p v-if="error" role="alert">{{ error }}</p>
      <template v-if="data">
        <h3>
          {{ data.changed }} 个名额有变化 · {{ data.unchanged }} 个名额保持原状
        </h3>
        <p>
          有效已派 {{ data.before.assigned }} → {{ data.after.assigned }} · 缺额
          {{ data.before.missing }} → {{ data.after.missing }}
        </p>
        <p v-if="data.historicalFieldsUnavailable.length">
          较早记录未保存下列字段，此次比较已略过：{{
            data.historicalFieldsUnavailable.join('、')
          }}
        </p>
        <table>
          <thead>
            <tr>
              <th>岗位</th>
              <th>基准已派</th>
              <th>对照已派</th>
              <th>应派变化</th>
              <th>实派变化</th>
              <th>缺额变化</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in data.roles" :key="r.role">
              <td>{{ r.role }}</td>
              <td>{{ r.before.assigned }}</td>
              <td>{{ r.after.assigned }}</td>
              <td>{{ signed(r.delta.required) }}</td>
              <td>{{ signed(r.delta.assigned) }}</td>
              <td>{{ signed(r.delta.missing) }}</td>
            </tr>
          </tbody>
        </table>
        <div class="filters">
          <label
            >变化类别<select v-model="filter">
              <option value="">全部</option>
              <option
                v-for="(value, key) in data.counts"
                :key="key"
                :value="key"
              >
                {{ names[key] }} · {{ value }}
              </option>
            </select></label
          >
          <label
            >岗位<select v-model="role">
              <option value="">全部</option>
              <option v-for="r in data.roles" :key="r.role">
                {{ r.role }}
              </option>
            </select></label
          >
          <label>名额或任务<input type="search" v-model.trim="query" /></label
          ><button @click="download">导出当前筛选</button>
        </div>
        <article v-for="r in visible" :key="r.slot">
          <h4>{{ r.slot }}</h4>
          <p>{{ r.kinds.map((k) => names[k]).join(' / ') }}</p>
          <table>
            <thead>
              <tr>
                <th>字段</th>
                <th>基准</th>
                <th>对照</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="c in r.changes" :key="c.field">
                <td>{{ c.label }}</td>
                <td>{{ text(c.before) }}</td>
                <td>{{ text(c.after) }}</td>
              </tr>
            </tbody>
          </table>
          <button
            v-if="!data.to && !r.kinds.includes('LEFT_SHIFT')"
            @click="emit('open', r.task)"
          >
            查看当前任务
          </button>
        </article>
        <p v-if="!rows.length">当前筛选没有名额差异。</p>
        <div class="actions" v-if="rows.length > 15">
          <button :disabled="page === 0" @click="page--">上一页</button>
          <span>第 {{ page + 1 }} 页</span
          ><button :disabled="(page + 1) * 15 >= rows.length" @click="page++">
            下一页
          </button>
        </div>
      </template>
    </template>
  </section>
</template>
<style scoped>
.compare {
  margin-top: 14px;
  overflow: auto;
}
.compare article {
  padding: 10px 0;
  border-top: 1px solid #d6e0e1;
}
.compare h4 {
  overflow-wrap: anywhere;
}
</style>
