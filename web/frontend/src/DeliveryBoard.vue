<script setup lang="ts">
import { computed, ref, watch, onMounted, onUnmounted } from 'vue'
import { api, message } from './api'
import { encodeTable, saveFile } from './airportFiles'
type Timing = {
  samples: number
  medianMs: number | null
  p95Ms: number | null
  maximumMs: number | null
  clockDisagreement: number
}
type Hour = {
  at: string
  received: number
  published: number
  consumed: number
  held: number
}
type Event = {
  event: string
  message: string
  flight: string
  number: string
  direction: string
  stand: string
  revision: number
  received: string
  state: string | null
  attempts: number | null
  failure: string | null
  available: string | null
  published: string | null
  consumed: string | null
}
type Blocked = {
  event: string
  flight: string
  revision: number
  state: string
  attempts: number
  detail: string | null
  next: string
}
type Board = {
  day: string
  calculated: string
  seen: number
  confirmed: number
  consumed: number
  awaitingPublication: number
  awaitingConsumption: number
  held: number
  toPublication: Timing
  toConsumption: Timing
  hours: Hour[]
  events: Event[]
  totalEvents: number
  eventLimit: boolean
  attention: Blocked[]
  attentionLimit: boolean
}
const props = defineProps<{ epoch: number }>()
const emit = defineEmits<{ flight: [id: string] }>()
const day = ref(new Date().toISOString().slice(0, 10)),
  flight = ref(''),
  filter = ref('all'),
  page = ref(0),
  hour = ref('')
const panel = ref<'flow' | 'exceptions' | 'timing'>('flow'),
  data = ref<Board | null>(null),
  busy = ref(false),
  error = ref('')
let serial = 0
function phase(e: Event) {
  if (e.consumed) return 'applied'
  if (e.state === 'HELD') return 'held'
  if (e.published) return 'published'
  return 'pending'
}
const labels: Record<string, string> = {
  applied: '引擎已应用',
  held: '暂挂待处理',
  pending: '等待队列确认',
  published: '队列已确认',
}
const states: Record<string, string> = {
  HELD: '暂挂',
  LEASED: '发送中',
  PENDING: '待发送',
  PUBLISHED: '已确认',
}
const rows = computed(() =>
  (data.value?.events || []).filter(
    (e) =>
      (filter.value === 'all' || phase(e) === filter.value) &&
      (!hour.value || e.received.slice(0, 13) === hour.value),
  ),
)
const shown = computed(() =>
  rows.value.slice(page.value * 15, page.value * 15 + 15),
)
const timings = computed(() =>
  data.value
    ? [
        { name: '入库到队列确认', value: data.value.toPublication },
        { name: '入库到引擎应用', value: data.value.toConsumption },
      ]
    : [],
)
function elapsed(n: number | null) {
  if (n === null) return '—'
  if (n < 1000) return n + ' 毫秒'
  if (n < 60000) return (n / 1000).toFixed(2) + ' 秒'
  return (n / 60000).toFixed(1) + ' 分钟'
}
function stamp(text: string | null) {
  return text ? text.replace('T', ' ').slice(0, 23) : '—'
}
async function refresh() {
  const id = ++serial
  data.value = null
  busy.value = true
  error.value = ''
  page.value = 0
  if (!day.value) {
    busy.value = false
    return
  }
  try {
    const result = await api<Board>(
      'delivery-board?' +
        new URLSearchParams({ day: day.value, flightId: flight.value.trim() }),
    )
    if (id === serial) data.value = result
  } catch (e) {
    if (id === serial) error.value = message(e)
  } finally {
    if (id === serial) busy.value = false
  }
}
watch([day, flight], () => {
  serial++
  data.value = null
  busy.value = false
  error.value = ''
  hour.value = ''
})
watch([hour, filter], () => (page.value = 0))
watch(() => props.epoch, refresh)
onMounted(refresh)
onUnmounted(() => {
  serial++
})
function download() {
  const result = data.value
  if (!result) return
  if (panel.value === 'exceptions') {
    saveFile(
      '待发事项_' + result.day + '.csv',
      encodeTable(
        [
          [
            '事件',
            '航段',
            '修订',
            '状态',
            '尝试次数',
            '最近原因',
            '可处理时刻',
          ],
          ...result.attention.map((r) => [
            r.event,
            r.flight,
            String(r.revision),
            states[r.state] || r.state,
            String(r.attempts),
            r.detail || '',
            r.next,
          ]),
        ],
        true,
      ),
    )
  } else if (panel.value === 'timing') {
    saveFile(
      '接入时效_' + result.day + '.csv',
      encodeTable(
        [
          ['阶段', '样本数', '中位毫秒', 'P95毫秒', '最大毫秒', '时钟逆序数'],
          ...timings.value.map((r) => [
            r.name,
            String(r.value.samples),
            String(r.value.medianMs ?? ''),
            String(r.value.p95Ms ?? ''),
            String(r.value.maximumMs ?? ''),
            String(r.value.clockDisagreement),
          ]),
        ],
        true,
      ),
    )
  } else {
    saveFile(
      '报文处理_' + result.day + '.csv',
      encodeTable(
        [
          [
            '事件',
            '报文',
            '航班',
            '航段',
            '修订',
            '入库',
            '队列确认',
            '引擎应用',
            '处理阶段',
          ],
          ...rows.value.map((r) => [
            r.event,
            r.message,
            r.number,
            r.flight,
            String(r.revision),
            r.received,
            r.published || '',
            r.consumed || '',
            labels[phase(r)],
          ]),
        ],
        true,
      ),
    )
  }
}
</script>
<template>
  <section class="delivery">
    <form class="filters" @submit.prevent="refresh">
      <label>入库日期（UTC）<input v-model="day" type="date" required /></label>
      <label
        >航段标识<input
          v-model.trim="flight"
          placeholder="全部本场航段" /></label
      ><button :disabled="busy">读取运行情况</button>
    </form>
    <p v-if="busy">正在读取接入和消费记录…</p>
    <p role="alert" v-if="error">{{ error }}</p>
    <template v-if="data"
      ><div class="card">
        <h2>{{ data.day }} 入库修订</h2>
        <p>统计时刻 {{ stamp(data.calculated) }} UTC</p>
        <div class="metrics">
          <div>
            <small>入库</small><b>{{ data.seen }}</b>
          </div>
          <div>
            <small>队列确认</small><b>{{ data.confirmed }}</b>
          </div>
          <div>
            <small>引擎应用</small><b>{{ data.consumed }}</b>
          </div>
          <div>
            <small>队列确认待回</small><b>{{ data.awaitingPublication }}</b>
          </div>
          <div>
            <small>待引擎应用</small><b>{{ data.awaitingConsumption }}</b>
          </div>
        </div>
        <div class="actions">
          <button @click="panel = 'flow'" :aria-pressed="panel === 'flow'">
            逐报文
          </button>
          <button
            @click="panel = 'exceptions'"
            :aria-pressed="panel === 'exceptions'"
          >
            当前待处理
          </button>
          <button @click="panel = 'timing'" :aria-pressed="panel === 'timing'">
            时效与小时分布
          </button>
          <button @click="download">导出本视图</button>
        </div>
        <template v-if="panel === 'flow'">
          <div class="filters">
            <label
              >处理阶段<select v-model="filter">
                <option value="all">全部</option>
                <option v-for="(label, id) in labels" :key="id" :value="id">
                  {{ label }}
                </option>
              </select></label
            >
            <label
              >入库小时<select v-model="hour">
                <option value="">全天</option>
                <option
                  v-for="b in data.hours.filter((x) => x.received)"
                  :key="b.at"
                  :value="b.at.slice(0, 13)"
                >
                  {{ b.at.slice(11, 16) }}
                </option>
              </select></label
            >
          </div>
          <p v-if="data.eventLimit">
            仅展示最近 200 条修订，全天统计覆盖
            {{ data.totalEvents }} 条。可按航段查询完整明细。
          </p>
          <table>
            <thead>
              <tr>
                <th>航班 / 航段</th>
                <th>入库 / 修订</th>
                <th>队列确认</th>
                <th>引擎应用</th>
                <th>状态</th>
                <th>查看</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="r in shown" :key="r.event">
                <td>
                  {{ r.number }}<small>{{ r.flight }}</small>
                </td>
                <td>
                  {{ stamp(r.received) }}<small>修订 {{ r.revision }}</small>
                </td>
                <td>{{ stamp(r.published) }}</td>
                <td>{{ stamp(r.consumed) }}</td>
                <td>{{ labels[phase(r)] }}</td>
                <td>
                  <button @click="emit('flight', r.flight)">查看航段</button>
                </td>
              </tr>
            </tbody>
          </table>
          <p v-if="!rows.length">本次查询没有匹配的航班修订。</p>
          <div class="actions" v-if="rows.length > 15">
            <button :disabled="page === 0" @click="page--">上一页</button
            ><span>第 {{ page + 1 }} 页</span
            ><button :disabled="(page + 1) * 15 >= rows.length" @click="page++">
              下一页
            </button>
          </div>
        </template>
        <template v-else-if="panel === 'exceptions'"
          ><h3>当前需要核查的发布事项</h3>
          <p>
            包括历次入库事件中仍暂挂、失败待重发或发送租期届满的事项。按当前状态列出。
          </p>
          <table>
            <thead>
              <tr>
                <th>航段</th>
                <th>修订</th>
                <th>状态</th>
                <th>尝试次数</th>
                <th>原因</th>
                <th>下次可处理时刻</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="r in data.attention" :key="r.event">
                <td>
                  <button @click="emit('flight', r.flight)">
                    {{ r.flight }}
                  </button>
                </td>
                <td>{{ r.revision }}</td>
                <td>{{ states[r.state] || r.state }}</td>
                <td>{{ r.attempts }}</td>
                <td>{{ r.detail || '待核实' }}</td>
                <td>{{ stamp(r.next) }}</td>
              </tr>
            </tbody>
          </table>
          <p v-if="data.attentionLimit">当前展示前 100 项。</p>
          <p v-if="!data.attention.length">当前没有符合条件的待发事项。</p>
        </template>
        <template v-else
          ><h3>已取得回执的样本时效</h3>
          <table>
            <thead>
              <tr>
                <th>阶段</th>
                <th>样本数</th>
                <th>中位数</th>
                <th>95 分位</th>
                <th>最大值</th>
                <th>时钟逆序</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="r in timings" :key="r.name">
                <td>{{ r.name }}</td>
                <td>{{ r.value.samples }}</td>
                <td>{{ elapsed(r.value.medianMs) }}</td>
                <td>{{ elapsed(r.value.p95Ms) }}</td>
                <td>{{ elapsed(r.value.maximumMs) }}</td>
                <td>{{ r.value.clockDisagreement }}</td>
              </tr>
            </tbody>
          </table>
          <h3>按入库小时分布</h3>
          <table>
            <thead>
              <tr>
                <th>UTC 小时</th>
                <th>入库</th>
                <th>队列确认</th>
                <th>引擎应用</th>
                <th>暂挂</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="b in data.hours" :key="b.at">
                <td>{{ b.at.slice(11, 16) }}</td>
                <td>{{ b.received }}</td>
                <td>{{ b.published }}</td>
                <td>{{ b.consumed }}</td>
                <td>{{ b.held }}</td>
              </tr>
            </tbody>
          </table>
        </template>
      </div></template
    >
  </section>
</template>
<style scoped>
.delivery .card {
  overflow-x: auto;
}
.delivery .actions {
  margin: 12px 0;
}
.delivery [aria-pressed='true'] {
  background: #164e5b;
  color: white;
}
</style>
