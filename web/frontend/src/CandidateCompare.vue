<script setup lang="ts">
import { computed, ref, watch, onUnmounted } from 'vue'
import { api, message } from './api'
import type { Candidate, Journey } from './api'
import { encodeTable, saveFile } from './airportFiles'
type Interval = { from: string; until: string; detail: string; covers: boolean }
type Commitment = {
  slot: string
  task: string
  flight: string
  stand: string
  role: string
  start: string
  end: string
  due: string
  review: string | null
  relation: string
  latest: boolean
}
type Evaluation = {
  person: string
  name: string
  eligible: boolean
  reason: string
  idleMinutes: number | null
  duty: Interval[]
  qualifications: Interval[]
  stands: string[]
  absences: Interval[]
  commitments: Commitment[]
  travel: Journey[]
  referencesLimited: boolean
}
type Evidence = {
  task: string
  slot: string
  role: string
  stand: string
  start: string
  end: string
  due: string
  taskVersion: number
  slotVersion: number
  prerequisite: {
    name: string | null
    status: string
    expected: string | null
    owner: string | null
  }
  people: Evaluation[]
}
const props = defineProps<{
  task: string
  slot: string
  selected: string
  options: Candidate[]
  taskVersion: number
  slotVersion: number
}>()
const expanded = ref(false),
  other = ref(''),
  data = ref<Evidence | null>(null),
  busy = ref(false),
  error = ref('')
let serial = 0
const available = computed(() =>
  props.options.filter((x) => x.personId !== props.selected),
)
async function load() {
  const id = ++serial
  data.value = null
  error.value = ''
  busy.value = false
  if (!expanded.value || !props.selected || !props.slot) return
  const q = new URLSearchParams({ slotId: props.slot, person: props.selected })
  if (other.value && other.value !== props.selected)
    q.set('compare', other.value)
  busy.value = true
  try {
    const result = await api<Evidence>(
      'tasks/' + encodeURIComponent(props.task) + '/evidence?' + q,
    )
    if (id !== serial) return
    if (
      result.slotVersion !== props.slotVersion ||
      result.taskVersion !== props.taskVersion
    )
      throw Error('名额或任务已变化，请刷新工作台后重新核算')
    data.value = result
  } catch (e) {
    if (id === serial) error.value = message(e)
  } finally {
    if (id === serial) busy.value = false
  }
}
watch(
  [
    expanded,
    () => props.task,
    () => props.slot,
    () => props.selected,
    () => props.taskVersion,
    () => props.slotVersion,
    other,
  ],
  load,
)
watch(
  () => props.options,
  () => {
    if (!available.value.some((x) => x.personId === other.value))
      other.value = ''
  },
)
onUnmounted(() => {
  serial++
})
function stamp(value: string | null) {
  return value ? value.replace('T', ' ').slice(0, 19) : '—'
}
function interval(span: Interval) {
  return stamp(span.from) + ' 至 ' + stamp(span.until)
}
function download() {
  const evidence = data.value
  if (!evidence) return
  const rows = [['名额', '人员', '资料分类', '起始', '终止', '内容', '结论']]
  for (const person of evidence.people) {
    rows.push([
      evidence.slot,
      person.name,
      '可派性',
      '',
      '',
      person.reason,
      person.eligible ? '可选' : '受限',
    ])
    for (const r of person.duty)
      rows.push([
        evidence.slot,
        person.name,
        '值班',
        r.from,
        r.until,
        r.detail,
        r.covers ? '覆盖全程' : '部分覆盖',
      ])
    for (const r of person.qualifications)
      rows.push([
        evidence.slot,
        person.name,
        '资格',
        r.from,
        r.until,
        r.detail,
        r.covers ? '覆盖全程' : '部分覆盖',
      ])
    for (const r of person.absences)
      rows.push([
        evidence.slot,
        person.name,
        '缺勤',
        r.from,
        r.until,
        r.detail,
        '与作业相交',
      ])
    for (const c of person.commitments)
      rows.push([
        evidence.slot,
        person.name,
        c.relation,
        c.start,
        c.end,
        c.flight + ' ' + c.stand,
        c.review || '已占用',
      ])
    for (const j of person.travel)
      rows.push([
        evidence.slot,
        person.name,
        '转场',
        j.readyAt,
        j.dueAt,
        j.origin + ' → ' + j.destination,
        j.marginMinutes === null
          ? j.condition
          : '余量 ' + j.marginMinutes + ' 分钟',
      ])
    for (const stand of person.stands)
      rows.push([
        evidence.slot,
        person.name,
        '专项授权',
        '',
        '',
        stand,
        '授权机位',
      ])
  }
  saveFile('候选复核_' + evidence.role + '.csv', encodeTable(rows, true))
}
</script>
<template>
  <section class="person-check">
    <button
      :disabled="!selected"
      :aria-expanded="expanded"
      @click="expanded = !expanded"
    >
      查看选人依据与比较
    </button>
    <template v-if="expanded">
      <label
        >并列核对其他候选人<select v-model="other">
          <option value="">仅查看当前人选</option>
          <option v-for="p in available" :key="p.personId" :value="p.personId">
            {{ p.personName }} · {{ p.personId }}
          </option>
        </select></label
      >
      <p v-if="busy">正在读取此名额的选人依据…</p>
      <p v-if="error" role="alert">{{ error }}</p>
      <template v-if="data">
        <h3>
          {{ data.role }} · {{ data.stand }} · 任务版本 {{ data.taskVersion }}
        </h3>
        <p>
          {{ stamp(data.start) }} 至 {{ stamp(data.end) }} · 最迟到位
          {{ stamp(data.due) }}
        </p>
        <p>
          前序：{{ data.prerequisite.status }}
          <span v-if="data.prerequisite.name"
            >{{ data.prerequisite.name }} ·
            {{ data.prerequisite.owner || '待核' }} ·
            {{ stamp(data.prerequisite.expected) }}</span
          >
        </p>
        <button @click="download">导出本次核对明细</button>
        <article v-for="p in data.people" :key="p.person">
          <h4>
            {{ p.name }} · {{ p.person }} · {{ p.eligible ? '可选' : '受限' }}
          </h4>
          <p>
            {{ p.reason
            }}<small v-if="p.idleMinutes !== null"
              >空闲排序依据 {{ p.idleMinutes }} 分钟</small
            >
          </p>
          <details open>
            <summary>在岗和资格</summary>
            <table>
              <thead>
                <tr>
                  <th>类别</th>
                  <th>实际区间</th>
                  <th>依据</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="r in p.duty" :key="'r' + r.from">
                  <td>班表</td>
                  <td>{{ interval(r) }}</td>
                  <td>
                    起班机位 {{ r.detail }} ·
                    {{ r.covers ? '覆盖全程' : '部分覆盖' }}
                  </td>
                </tr>
                <tr v-if="!p.duty.length">
                  <td>班表</td>
                  <td colspan="2">该时段无相交班段</td>
                </tr>
                <tr v-for="r in p.qualifications" :key="'q' + r.from">
                  <td>资格</td>
                  <td>{{ interval(r) }}</td>
                  <td>
                    {{ r.detail }} · {{ r.covers ? '覆盖全程' : '部分覆盖' }}
                  </td>
                </tr>
                <tr v-if="!p.qualifications.length">
                  <td>资格</td>
                  <td colspan="2">该时段无相交的岗位资格</td>
                </tr>
                <tr v-for="r in p.absences" :key="'a' + r.from + r.until">
                  <td>缺勤</td>
                  <td>{{ interval(r) }}</td>
                  <td>{{ r.detail }}</td>
                </tr>
              </tbody>
            </table>
            <p>
              专项机位：{{
                p.stands.length
                  ? p.stands.join('、')
                  : '此岗位未设置专项机位清单'
              }}
            </p>
          </details>
          <details>
            <summary>
              相邻占用和转场（{{ p.commitments.length }} 个相关名额）
            </summary>
            <table v-if="p.commitments.length">
              <thead>
                <tr>
                  <th>关系</th>
                  <th>航班 / 机位</th>
                  <th>作业时段</th>
                  <th>分工</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="c in p.commitments" :key="c.slot">
                  <td>{{ c.relation }}</td>
                  <td>{{ c.flight }} · {{ c.stand }}</td>
                  <td>{{ stamp(c.start) }} 至 {{ stamp(c.end) }}</td>
                  <td>
                    {{ c.review || '已确认'
                    }}<small v-if="!c.latest">航班修订待应用</small>
                  </td>
                </tr>
              </tbody>
            </table>
            <p v-else>没有相交或前后相邻的已占名额。</p>
            <p v-for="(j, i) in p.travel" :key="i">
              {{ j.origin }} → {{ j.destination }} · {{ j.condition }} ·
              {{
                j.marginMinutes === null
                  ? '通行时间待核'
                  : '到位余量 ' + j.marginMinutes + ' 分钟'
              }}
            </p>
          </details>
          <p v-if="p.referencesLimited">
            显示的资料已达到明细上限；可派性按引擎当前规则判断。
          </p>
        </article>
      </template>
    </template>
  </section>
</template>
<style scoped>
.person-check {
  padding: 10px 0;
}
.person-check article {
  border-top: 1px solid #cbd7dc;
  overflow: auto;
}
.person-check summary {
  cursor: pointer;
}
.person-check p {
  font-size: 14px;
}
</style>
