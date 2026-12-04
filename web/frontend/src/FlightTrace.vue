<script setup lang="ts">
import { ref, watch, onUnmounted } from 'vue'
import { api, message, statusNames } from './api'
type Step = {
  item: {
    revision: number
    sourceVersion: number
    message: string
    event: string
    delivery: string | null
    attempts: number | null
    received: string
    published: string | null
    consumed: string | null
  }
  changes: { label: string; before: string | null; after: string | null }[]
}
type Task = {
  id: string
  template: string
  state: string
  applied: number
  linked: boolean
  shift: string
  required: number
  assigned: number
}
type Trace = {
  flightId: string
  latest: number
  applied: number
  anchor: number
  steps: Step[]
  before: number | null
  tasks: Task[]
  tasksLimited: boolean
}
const props = defineProps<{ flight: string }>()
const emit = defineEmits<{ close: []; open: [task: string] }>()
const trace = ref<Trace | null>(null),
  busy = ref(false),
  error = ref('')
let seq = 0
async function fetchPage(next = false) {
  const id = ++seq,
    previous = trace.value
  if (!next) trace.value = null
  error.value = ''
  busy.value = true
  const params = new URLSearchParams()
  if (next && previous?.before) {
    params.set('anchor', String(previous.anchor))
    params.set('before', String(previous.before))
  }
  try {
    const data = await api<Trace>(
      'flight-trace/' + encodeURIComponent(props.flight) + '?' + params,
    )
    if (id !== seq) return
    if (next && previous) data.steps = [...previous.steps, ...data.steps]
    trace.value = data
  } catch (err) {
    if (id === seq) error.value = message(err)
  } finally {
    if (id === seq) busy.value = false
  }
}
watch(
  () => props.flight,
  () => fetchPage(),
  { immediate: true },
)
onUnmounted(() => {
  seq++
})
function time(value: string | null) {
  return value ? value.replace('T', ' ').slice(0, 23) : '待处理'
}
function label(value: string | null) {
  return value ? statusNames[value] || value : '—'
}
</script>
<template>
  <section class="card trace" aria-live="polite">
    <div class="actions">
      <h2>航班修订与任务生成</h2>
      <button @click="emit('close')">收起</button>
    </div>
    <p>{{ flight }}</p>
    <p v-if="busy">正在读取修订…</p>
    <p v-if="error" role="alert">{{ error }}</p>
    <template v-if="trace">
      <p>最新入库 {{ trace.latest }} · 引擎已应用 {{ trace.applied }}</p>
      <section
        v-for="step in trace.steps"
        :key="step.item.revision"
        class="revision"
      >
        <h3>
          修订 {{ step.item.revision }} · 源版本 {{ step.item.sourceVersion }}
        </h3>
        <dl class="chain">
          <div>
            <dt>航班入库</dt>
            <dd>{{ time(step.item.received) }}</dd>
          </div>
          <div>
            <dt>队列确认</dt>
            <dd>{{ time(step.item.published) }}</dd>
          </div>
          <div>
            <dt>引擎应用</dt>
            <dd>{{ time(step.item.consumed) }}</dd>
          </div>
        </dl>
        <table v-if="step.changes.length">
          <thead>
            <tr>
              <th>变更项</th>
              <th>此前</th>
              <th>本版</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="d in step.changes" :key="d.label">
              <td>{{ d.label }}</td>
              <td>{{ label(d.before) }}</td>
              <td>{{ label(d.after) }}</td>
            </tr>
          </tbody>
        </table>
        <p v-else>本版没有上述业务字段变化。</p>
        <details>
          <summary>对账标识</summary>
          <p>报文 {{ step.item.message }}<br />事件 {{ step.item.event }}</p>
        </details>
      </section>
      <button v-if="trace.before" @click="fetchPage(true)" :disabled="busy">
        更早的修订
      </button>
      <h3>当前关联的保障任务</h3>
      <table v-if="trace.tasks.length">
        <thead>
          <tr>
            <th>模板 / 班次</th>
            <th>航段关联</th>
            <th>人员分工</th>
            <th>办理</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="task in trace.tasks" :key="task.id">
            <td>{{ task.template }} · {{ task.shift }}</td>
            <td>
              {{ task.linked ? '有效' : '已撤销' }} · 修订 {{ task.applied }}
            </td>
            <td>{{ task.assigned }} / {{ task.required }}</td>
            <td><button @click="emit('open', task.id)">查看任务</button></td>
          </tr>
        </tbody>
      </table>
      <p v-else>当前还没有关联的保障任务。</p>
      <p v-if="trace.tasksLimited">
        已列出前 100 项，完整清单可在任务分工查询。
      </p>
    </template>
  </section>
</template>
<style scoped>
.trace {
  margin-top: 14px;
}
.revision {
  border-top: 1px solid #d5dfe1;
  padding: 10px 0;
}
.trace h2 {
  margin-right: auto;
}
.chain {
  display: flex;
  gap: 18px;
  flex-wrap: wrap;
}
.chain dt {
  color: #526673;
}
.chain dd {
  margin: 5px 0;
  font-variant-numeric: tabular-nums;
}
.trace details {
  margin: 8px 0;
}
</style>
