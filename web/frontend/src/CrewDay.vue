<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { api, message } from './api'

type Span = { from: string; until: string }
type Duty = Span & { place: string }
type Booking = Span & {
  task: string
  slot: string
  role: string
  stand: string
  flight: string
  review: string | null
}
type Person = {
  id: string
  name: string
  roster: Duty[]
  absence: Duty[]
  bookings: Booking[]
  free: Span[]
  rosterMinutes: number
  availableMinutes: number
  bookedMinutes: number
  offDutyMinutes: number
  doubleBookedMinutes: number
}
type Bucket = Span & {
  staff: number
  absent: number
  demand: number
  assigned: number
  review: number
  open: number
}
type Result = { day: string; people: Person[]; periods: Bucket[] }
const props = defineProps<{ epoch: number }>()
const emit = defineEmits<{ open: [task: string] }>()
const date = ref(new Date().toISOString().slice(0, 10)),
  data = ref<Result | null>(null),
  selected = ref('')
const filter = ref(''),
  filterMode = ref('all'),
  hour = ref(0),
  error = ref(''),
  busy = ref(false)
let serial = 0
async function query() {
  const id = ++serial
  data.value = null
  error.value = ''
  if (!date.value) {
    busy.value = false
    return
  }
  busy.value = true
  try {
    const day = await api<Result>(
      'crew-day?' + new URLSearchParams({ day: date.value }),
    )
    if (id !== serial) return
    data.value = day
    if (!day.people.some((p) => p.id === selected.value))
      selected.value = day.people[0]?.id || ''
  } catch (err) {
    if (id === serial) error.value = message(err)
  } finally {
    if (id === serial) busy.value = false
  }
}
const listed = computed(() => {
  const term = filter.value.trim().toLowerCase()
  return (data.value?.people || []).filter(
    (p) =>
      (!term || (p.name + ' ' + p.id).toLowerCase().includes(term)) &&
      (filterMode.value === 'all' ||
        (filterMode.value === 'free' && p.free.length > 0) ||
        (filterMode.value === 'issues' &&
          (p.offDutyMinutes > 0 ||
            p.doubleBookedMinutes > 0 ||
            p.bookings.some((b) => b.review)))),
  )
})
const person = computed(
  () => listed.value.find((p) => p.id === selected.value) || listed.value[0],
)
const point = computed(() => data.value?.periods[hour.value])
const maxDemand = computed(() =>
  Math.max(1, ...(data.value?.periods || []).map((p) => p.demand)),
)
function time(value: string) {
  return value.slice(11, 16)
}
function full(value: string) {
  return value.replace('T', ' ').slice(0, 19)
}
function minutes(value: number) {
  return Math.floor(value / 60) + ' 小时 ' + (value % 60) + ' 分'
}
function within(span: Span, at: string) {
  return span.from <= at && at < span.until
}
const atPoint = computed(() => {
  if (!point.value || !data.value) return []
  const at = point.value.from
  return data.value.people
    .filter(
      (p) =>
        p.roster.some((r) => within(r, at)) ||
        p.bookings.some((b) => within(b, at)),
    )
    .map((p) => ({
      person: p,
      absent: p.absence.some((a) => within(a, at)),
      slots: p.bookings.filter((b) => within(b, at)),
    }))
})
function selectPerson(p: Person) {
  filterMode.value = 'all'
  filter.value = ''
  selected.value = p.id
}
watch([date, () => props.epoch], query)
onMounted(query)
onUnmounted(() => {
  serial++
})
</script>
<template>
  <section class="crew-day">
    <form class="filters" @submit.prevent="query">
      <label
        >值班日期（UTC）<input v-model="date" type="date" required
      /></label>
      <button :disabled="busy">查询</button>
    </form>
    <p v-if="busy">正在读取值班时段…</p>
    <p v-if="error" role="alert">{{ error }}</p>
    <template v-if="data">
      <section class="card coverage">
        <h2>半小时保障需求</h2>
        <p>每个刻度显示当时正在进行的作业名额。选择一个时刻查看当班人员。</p>
        <div class="bars" aria-label="半小时刻度">
          <button
            v-for="(b, i) in data.periods"
            :key="b.from"
            :aria-pressed="i === hour"
            :title="time(b.from) + ' · 应派 ' + b.demand + ' · 缺额 ' + b.open"
            @click="hour = i"
            :class="{ picked: i === hour, short: b.open > 0 }"
          >
            <meter
              :value="b.demand"
              :max="maxDemand"
              :aria-label="time(b.from) + '需求'"
            />
            <span v-if="i % 4 === 0">{{ time(b.from).slice(0, 2) }}</span>
          </button>
        </div>
        <template v-if="point">
          <h3>{{ time(point.from) }} 人员和名额</h3>
          <div class="stats">
            <span>在岗 {{ point.staff }}</span
            ><span>缺勤 {{ point.absent }}</span>
            <span>应派 {{ point.demand }}</span
            ><span>有效已派 {{ point.assigned }}</span>
            <span>待落实 {{ point.open }}</span>
          </div>
          <details>
            <summary>
              查看此刻在班或有分工的人员（{{ atPoint.length }}）
            </summary>
            <table>
              <thead>
                <tr>
                  <th>人员</th>
                  <th>在岗情况</th>
                  <th>作业</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="x in atPoint" :key="x.person.id">
                  <td>
                    <button @click="selectPerson(x.person)">
                      {{ x.person.name }}
                    </button>
                  </td>
                  <td>
                    {{
                      x.absent
                        ? '缺勤'
                        : x.person.roster.some((r) => within(r, point!.from))
                          ? '在岗'
                          : '班表未覆盖'
                    }}
                  </td>
                  <td>
                    {{
                      x.slots
                        .map((s) => s.flight + ' · ' + s.role)
                        .join(' / ') || '无占用'
                    }}
                  </td>
                </tr>
              </tbody>
            </table>
          </details>
        </template>
      </section>
      <div class="crew-layout">
        <section class="card people">
          <h2>人员日历</h2>
          <label>姓名或工号<input type="search" v-model="filter" /></label>
          <label
            >筛选<select v-model="filterMode">
              <option value="all">全部人员</option>
              <option value="free">有空闲时段</option>
              <option value="issues">分工需核实</option>
            </select></label
          >
          <button
            v-for="p in listed"
            :key="p.id"
            :class="{ picked: person?.id === p.id }"
            @click="selected = p.id"
          >
            <strong>{{ p.name }}</strong> · {{ p.id
            }}<small>占用 {{ minutes(p.bookedMinutes) }}</small>
          </button>
          <p v-if="!listed.length">没有匹配的人员。</p>
        </section>
        <section v-if="person" class="card">
          <h2>{{ person.name }} · {{ person.id }}</h2>
          <div class="stats">
            <span>班表 {{ minutes(person.rosterMinutes) }}</span>
            <span>扣除缺勤后 {{ minutes(person.availableMinutes) }}</span
            ><span>作业占用 {{ minutes(person.bookedMinutes) }}</span>
          </div>
          <p
            v-if="person.offDutyMinutes || person.doubleBookedMinutes"
            class="problem"
          >
            在岗外占用 {{ person.offDutyMinutes }} 分钟 · 重复占用
            {{ person.doubleBookedMinutes }} 分钟
          </p>
          <h3>已占名额</h3>
          <table v-if="person.bookings.length">
            <thead>
              <tr>
                <th>航班 / 岗位</th>
                <th>时段（UTC）</th>
                <th>机位</th>
                <th>办理</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="b in person.bookings" :key="b.slot">
                <td>
                  {{ b.flight }} · {{ b.role
                  }}<small v-if="b.review">{{ b.review }}</small>
                </td>
                <td>
                  {{ full(b.from) }}<small>至 {{ full(b.until) }}</small>
                </td>
                <td>{{ b.stand }}</td>
                <td><button @click="emit('open', b.task)">查看分工</button></td>
              </tr>
            </tbody>
          </table>
          <p v-else>当日没有已占名额。</p>
          <h3>在岗空闲时段</h3>
          <ol v-if="person.free.length">
            <li v-for="span in person.free" :key="span.from">
              {{ full(span.from) }} 至 {{ full(span.until) }}
            </li>
          </ol>
          <p v-else>没有未占用的在岗时段。</p>
          <details>
            <summary>查看班表和缺勤原始区间</summary>
            <p v-for="r in person.roster" :key="r.from">
              值班 {{ full(r.from) }} 至 {{ full(r.until) }} · {{ r.place }}
            </p>
            <p v-for="a in person.absence" :key="a.from + a.until">
              缺勤 {{ full(a.from) }} 至 {{ full(a.until) }} · {{ a.place }}
            </p>
          </details>
        </section>
      </div>
    </template>
  </section>
</template>
<style scoped>
.crew-layout {
  display: grid;
  grid-template-columns: minmax(180px, 240px) minmax(0, 1fr);
  gap: 14px;
  margin-top: 14px;
  align-items: start;
}
.people {
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.people button {
  text-align: left;
}
.picked {
  outline: 2px solid #17636c;
}
.bars {
  display: flex;
  gap: 1px;
  min-height: 45px;
  overflow: auto;
}
.bars button {
  flex: 1;
  min-width: 12px;
  padding: 2px 0;
  border: 0;
  border-bottom: 3px solid #94adae;
}
.bars button.short {
  border-color: #af493c;
}
.bars meter {
  width: 100%;
  height: 12px;
}
.bars span {
  font: 10px monospace;
}
.stats {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
  margin: 12px 0;
}
.problem {
  color: #9b3c30;
}
.coverage details,
.crew-layout details {
  margin: 12px 0;
}
.crew-layout li {
  font-variant-numeric: tabular-nums;
}
</style>
