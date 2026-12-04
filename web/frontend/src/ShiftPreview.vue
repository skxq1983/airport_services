<script setup lang="ts">
import { ref, watch, onUnmounted } from 'vue'
import { api, message } from './api'
type Seat = {
  slotId: string
  taskId: string
  roleId: string
  stand: string
  starts: string
  ends: string
}
type Proposal = {
  seat: Seat
  person: { personId: string; personName: string } | null
  reason: string
  availableWhenChosen: number
}
type Plan = {
  shift: string
  scheduleVersion: number
  protectedSeats: number
  scanned: number
  totalOpen: number
  limited: boolean
  proposals: Proposal[]
}
const props = defineProps<{ shift: string }>()
const emit = defineEmits<{ open: [proposal: Proposal] }>()
const plan = ref<Plan | null>(null),
  busy = ref(false),
  error = ref('')
let seq = 0
watch(
  () => props.shift,
  () => {
    seq++
    plan.value = null
    busy.value = false
    error.value = ''
  },
)
onUnmounted(() => {
  seq++
})
async function calculate() {
  if (!props.shift || busy.value) return
  const id = ++seq
  error.value = ''
  busy.value = true
  plan.value = null
  try {
    const result = await api<Plan>(
      'shift-preview?' + new URLSearchParams({ shiftId: props.shift }),
    )
    if (id === seq) plan.value = result
  } catch (err) {
    if (id === seq) error.value = message(err)
  } finally {
    if (id === seq) busy.value = false
  }
}
</script>
<template>
  <section class="card preview-plan">
    <h2>本班空缺联合试排</h2>
    <p>保留所有已占名额。建议只供调度员选人，打开名额后确认才生效。</p>
    <button :disabled="busy || !shift" @click="calculate">
      {{ busy ? '正在核算' : '试排当前班次' }}
    </button>
    <p v-if="error" role="alert">{{ error }}</p>
    <template v-if="plan">
      <p>
        {{ plan.shift }} · 原有分工 {{ plan.protectedSeats }} 个 · 核算
        {{ plan.scanned }} / {{ plan.totalOpen }} 个空缺
      </p>
      <p v-if="plan.limited">
        本次受名额或核算额度限制。剩余名额可在任务分工逐个查看。
      </p>
      <table v-if="plan.proposals.length">
        <thead>
          <tr>
            <th>作业 / 岗位</th>
            <th>机位</th>
            <th>建议人选</th>
            <th>依据</th>
            <th>办理</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in plan.proposals" :key="row.seat.slotId">
            <td>
              {{ row.seat.taskId
              }}<small
                >{{ row.seat.roleId }} ·
                {{ row.seat.starts.replace('T', ' ') }}</small
              >
            </td>
            <td>{{ row.seat.stand }}</td>
            <td>{{ row.person?.personName || '待安排' }}</td>
            <td>{{ row.reason }}</td>
            <td><button @click="emit('open', row)">打开名额</button></td>
          </tr>
        </tbody>
      </table>
      <p v-else>本班没有待安排的空名额。</p>
    </template>
  </section>
</template>
<style scoped>
.preview-plan {
  margin-top: 14px;
  overflow: auto;
}
</style>
