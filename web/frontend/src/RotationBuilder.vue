<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  parsePatterns,
  parsePeople,
  parseRevisions,
  expandRoster,
  rosterCsv,
} from './rotation'
import type { WorkDay } from './rotation'
import { saveFile, encodeTable } from './airportFiles'
const emit = defineEmits<{ ready: [text: string] }>()
const today = new Date().toISOString().slice(0, 10)
const epoch = ref(today),
  from = ref(today),
  through = ref(today),
  zone = ref('+08:00')
const cycles = ref('plan,day,start,end,endDay\n'),
  people = ref('person_id,plan,phase,stand,offsetMinutes\n')
const edits = ref('person_id,date,action,start,end,endDay,stand,reason\n')
const rows = ref<WorkDay[]>([]),
  error = ref(''),
  query = ref(''),
  onlyOff = ref(false),
  page = ref(0),
  batch = ref(0)
const active = computed(() => rows.value.filter((r) => r.start))
const batches = computed(() => Math.ceil(active.value.length / 500))
const filtered = computed(() =>
  rows.value.filter(
    (r) =>
      (!query.value ||
        r.person.includes(query.value) ||
        r.plan.includes(query.value)) &&
      (!onlyOff.value || !r.start),
  ),
)
const shown = computed(() =>
  filtered.value.slice(page.value * 20, page.value * 20 + 20),
)
watch([epoch, from, through, zone, cycles, people, edits], () => {
  rows.value = []
  page.value = 0
  batch.value = 0
  error.value = ''
})
watch([query, onlyOff], () => {
  page.value = 0
})
function generate() {
  try {
    rows.value = expandRoster(
      parsePatterns(cycles.value),
      parsePeople(people.value),
      parseRevisions(edits.value),
      epoch.value,
      from.value,
      through.value,
      zone.value,
    )
    error.value = ''
  } catch (e) {
    rows.value = []
    error.value = e instanceof Error ? e.message : '无法编制班表'
  }
}
function adopt() {
  emit(
    'ready',
    rosterCsv(active.value.slice(batch.value * 500, batch.value * 500 + 500)),
  )
}
function download() {
  saveFile(
    '周期班表核对表.csv',
    encodeTable(
      [
        [
          '日期',
          '人员',
          '班制',
          '周期日',
          'UTC开始',
          'UTC结束',
          '起点',
          '依据',
        ],
        ...rows.value.map((r) => [
          r.date,
          r.person,
          r.plan,
          String(r.cycleDay),
          r.start || '',
          r.end || '',
          r.stand,
          r.reason,
        ]),
      ],
      true,
    ),
  )
}
</script>
<template>
  <section class="builder">
    <h3>由轮班周期编制值班区间</h3>
    <div class="actions">
      <label>周期第一天<input type="date" v-model="epoch" /></label
      ><label>编制起日<input type="date" v-model="from" /></label>
      <label>编制止日<input type="date" v-model="through" /></label
      ><label>当地时刻偏移<input v-model.trim="zone" /></label>
    </div>
    <label>班制与周期日<textarea rows="4" v-model="cycles"></textarea></label>
    <p>周期日从 1 连续编号。轮休留空起止时刻，跨至次日下班填 endDay=1。</p>
    <label
      >人员归属、起班机位和交错分钟<textarea
        rows="4"
        v-model="people"
      ></textarea>
    </label>
    <p>phase 为周期日偏移，offsetMinutes 为班组时刻偏移。无偏移均填 0。</p>
    <label>停班或改班例外<textarea rows="3" v-model="edits"></textarea></label>
    <p>OFF 表示停班，SET 使用明确的班段和机位，并填写依据。</p>
    <button @click="generate">展开并检查班段</button>
    <p role="alert" v-if="error">{{ error }}</p>
    <template v-if="rows.length">
      <h4>
        {{ active.length }} 个值班区间 ·
        {{ rows.length - active.length }} 个轮休日
      </h4>
      <div class="actions">
        <label>工号或班制<input type="search" v-model.trim="query" /></label>
        <label><input type="checkbox" v-model="onlyOff" />只看轮休</label
        ><button @click="download">导出核对表</button>
      </div>
      <table>
        <thead>
          <tr>
            <th>日期 / 人员</th>
            <th>班制 / 周期日</th>
            <th>UTC 班段</th>
            <th>机位</th>
            <th>依据</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in shown" :key="r.person + r.date">
            <td>{{ r.date }} · {{ r.person }}</td>
            <td>{{ r.plan }} · {{ r.cycleDay }}</td>
            <td>
              {{ r.start || '轮休' }}<small v-if="r.end">至 {{ r.end }}</small>
            </td>
            <td>{{ r.stand }}</td>
            <td>{{ r.reason }}</td>
          </tr>
        </tbody>
      </table>
      <div class="actions">
        <button :disabled="page === 0" @click="page--">上一页</button
        ><button :disabled="(page + 1) * 20 >= filtered.length" @click="page++">
          下一页
        </button>
      </div>
      <div class="actions" v-if="batches">
        <label
          >待登记批次<select v-model.number="batch">
            <option v-for="i in batches" :key="i" :value="i - 1">
              {{ i }} / {{ batches }}
            </option>
          </select></label
        >
        <button @click="adopt">将本批值班区间填入待登记区</button>
      </div>
    </template>
  </section>
</template>
<style scoped>
.builder {
  background: #f3f7f8;
  padding: 12px;
}
.builder textarea {
  width: 100%;
  font: 13px monospace;
}
</style>
