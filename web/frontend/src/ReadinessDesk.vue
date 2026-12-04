<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { api, message } from './api'
import ReferenceImport from './ReferenceImport.vue'

type Definition = {
  id: string
  group: string
  title: string
  purpose: string
  action: string
}
type Report = {
  report: Definition
  from: string
  through: string
  columns: string[]
  rows: (string | null)[][]
  limited: boolean
}
const props = defineProps<{ epoch: number }>()
const today = new Date().toISOString().slice(0, 10)
const from = ref(today)
const through = ref(today)
const catalog = ref<Definition[]>([])
const selected = ref('')
const group = ref('')
const search = ref('')
const data = ref<Report | null>(null)
const alert = ref('')
const busy = ref(false)
const groups = computed(() =>
  Array.from(new Set(catalog.value.map((x) => x.group))),
)
const choices = computed(() =>
  catalog.value.filter(
    (x) =>
      (!group.value || x.group === group.value) &&
      (!search.value.trim() ||
        (x.title + x.purpose).includes(search.value.trim())),
  ),
)
const info = computed(() => catalog.value.find((x) => x.id === selected.value))
let requestId = 0
let active = true

async function loadCatalog() {
  try {
    const result = await api<Definition[]>('readiness')
    if (!active) return
    catalog.value = result
    if (result.length) selected.value = result[0].id
    await run()
  } catch (error) {
    if (active) alert.value = message(error)
  }
}
async function run() {
  const ticket = ++requestId
  data.value = null
  alert.value = ''
  busy.value = false
  if (!selected.value) return
  if (!from.value || !through.value || through.value < from.value) {
    alert.value = '请选择有效的起止日期'
    return
  }
  busy.value = true
  const params = new URLSearchParams({
    from: from.value,
    through: through.value,
  })
  try {
    const result = await api<Report>(
      'readiness/' + encodeURIComponent(selected.value) + '?' + params,
    )
    if (active && ticket === requestId) data.value = result
  } catch (error) {
    if (active && ticket === requestId) alert.value = message(error)
  } finally {
    if (active && ticket === requestId) busy.value = false
  }
}
function select(id: string) {
  selected.value = id
  void run()
}
watch([from, through], () => {
  ++requestId
  busy.value = false
  data.value = null
  alert.value = ''
})
watch(choices, (list) => {
  if (!list.some((x) => x.id === selected.value)) select(list[0]?.id || '')
})
watch(
  () => props.epoch,
  () => {
    if (catalog.value.length) void run()
  },
)
onMounted(loadCatalog)
onUnmounted(() => {
  active = false
  ++requestId
})

function exportCsv() {
  const report = data.value
  if (!report) return
  function cell(value: string | null) {
    const raw = value ?? ''
    const safe = /^[\s]*[=+@-]/.test(raw) ? "'" + raw : raw
    return '"' + safe.replace(/"/g, '""') + '"'
  }
  const records = [report.columns, ...report.rows]
  const text = records.map((row) => row.map(cell).join(',')).join('\r\n')
  const url = URL.createObjectURL(
    new Blob(['\uFEFF', text], { type: 'text/csv;charset=utf-8' }),
  )
  const link = document.createElement('a')
  link.href = url
  link.download =
    report.report.title + '_' + report.from + '_' + report.through + '.csv'
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 4000)
}
</script>
<template>
  <ReferenceImport />
  <div class="readiness">
    <aside class="card query-list">
      <label
        >业务分类<select v-model="group">
          <option value="">全部</option>
          <option v-for="g in groups" :key="g">{{ g }}</option>
        </select></label
      >
      <label
        >查找核查项<input
          v-model="search"
          type="search"
          placeholder="如：前序、班表、缺额"
      /></label>
      <button
        v-for="item in choices"
        :key="item.id"
        :class="{ chosen: selected === item.id }"
        @click="select(item.id)"
      >
        {{ item.title }}
      </button>
      <p v-if="catalog.length && !choices.length">没有匹配的核查项</p>
    </aside>
    <section class="card report-area" aria-live="polite">
      <h2 v-if="info">{{ info.title }}</h2>
      <p v-if="info">{{ info.purpose }}</p>
      <form class="filters" @submit.prevent="run">
        <label
          >起始日期（UTC）<input type="date" v-model="from" required
        /></label>
        <label
          >截至日期（UTC）<input type="date" v-model="through" required
        /></label>
        <button class="primary" :disabled="busy || !info">核查</button>
      </form>
      <p v-if="busy">正在核查…</p>
      <p v-if="alert" role="alert">{{ alert }}</p>
      <template v-if="data">
        <div class="actions">
          <strong
            >{{ data.rows.length }} 条{{
              data.limited ? '（已截取）' : ''
            }}</strong
          >
          <button @click="exportCsv">导出当前结果</button>
        </div>
        <p v-if="data.limited">仅显示前 200 条，可缩短日期范围查看其他记录。</p>
        <table v-if="data.rows.length">
          <thead>
            <tr>
              <th v-for="column in data.columns" :key="column">{{ column }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(row, i) in data.rows" :key="i">
              <td v-for="(value, j) in row" :key="j">{{ value ?? '—' }}</td>
            </tr>
          </tbody>
        </table>
        <p v-else>所选范围内没有符合此核查条件的记录。</p>
        <p class="guidance">{{ data.report.action }}</p>
      </template>
    </section>
  </div>
</template>
<style scoped>
.readiness {
  display: grid;
  grid-template-columns: minmax(200px, 260px) minmax(0, 1fr);
  gap: 15px;
  align-items: start;
}
.query-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
  max-height: 76vh;
  overflow: auto;
}
.query-list label {
  margin: 5px 0;
}
.query-list button {
  text-align: left;
  border: 0;
  background: #edf2f4;
}
.query-list button.chosen {
  background: #164e5b;
  color: white;
}
.report-area {
  min-width: 0;
  overflow: auto;
}
.report-area td {
  white-space: normal;
}
.guidance {
  border-top: 1px solid #d1dadf;
  padding-top: 12px;
}
</style>
