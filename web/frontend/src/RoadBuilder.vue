<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { parseRoads, parseStands, routeMatrix, routeCsv } from './roadNetwork'
import type { RoutePair } from './roadNetwork'
import { saveFile, encodeTable } from './airportFiles'
const emit = defineEmits<{ ready: [text: string] }>()
const stands = ref('stand,node,sameStandMinutes\n'),
  roads = ref('from,to,mode,minutes,closed\n'),
  mode = ref('')
const pairs = ref<RoutePair[]>([]),
  error = ref(''),
  page = ref(0),
  missingOnly = ref(false),
  search = ref('')
const selectedBatch = ref(0)
const filtered = computed(() =>
  pairs.value.filter(
    (p) =>
      (!missingOnly.value || !p.paths.length) &&
      (!search.value ||
        p.origin.includes(search.value) ||
        p.destination.includes(search.value)),
  ),
)
const shown = computed(() =>
  filtered.value.slice(page.value * 20, page.value * 20 + 20),
)
const ready = computed(() => pairs.value.filter((p) => p.paths.length > 0))
const batches = computed(() => Math.ceil(ready.value.length / 500))
watch([stands, roads, mode], () => {
  pairs.value = []
  page.value = 0
  error.value = ''
  selectedBatch.value = 0
})
watch([search, missingOnly], () => {
  page.value = 0
})
function make() {
  try {
    if (!mode.value.trim()) throw Error('请指定本次计算的通行方式')
    pairs.value = routeMatrix(
      parseStands(stands.value),
      parseRoads(roads.value),
      mode.value.trim(),
    )
    error.value = ''
    page.value = 0
  } catch (e) {
    pairs.value = []
    error.value = e instanceof Error ? e.message : '无法计算路网'
  }
}
function use() {
  const batch = ready.value.slice(
    selectedBatch.value * 500,
    selectedBatch.value * 500 + 500,
  )
  emit('ready', routeCsv(batch))
}
function download() {
  saveFile(
    '机位通行核算.csv',
    encodeTable(
      [
        [
          '起点',
          '终点',
          '首选分钟',
          '路径',
          '备选分钟',
          '备选路径',
          '待核原因',
        ],
        ...pairs.value.map((p) => [
          p.origin,
          p.destination,
          String(p.paths[0]?.minutes ?? ''),
          p.paths[0]?.nodes.join(' → ') || '',
          String(p.paths[1]?.minutes ?? ''),
          p.paths[1]?.nodes.join(' → ') || '',
          p.reason,
        ]),
      ],
      true,
    ),
  )
}
</script>
<template>
  <section class="builder">
    <h3>由机位路网编制常态转场表</h3>
    <label>机位与路网点位<textarea rows="4" v-model="stands"></textarea></label>
    <p>第三列填写已核准的同机位分钟数，留空时该方向进入待核。</p>
    <label
      >道路、有向耗时和封闭状态<textarea rows="5" v-model="roads"></textarea>
    </label>
    <p>每行一条单向道路。closed 列填 true 或 false，单向道路需要分别登记。</p>
    <label
      >本次通行方式<input v-model.trim="mode" placeholder="与 mode 列一致"
    /></label>
    <button @click="make">核算可达路径</button>
    <p v-if="error" role="alert">{{ error }}</p>
    <template v-if="pairs.length">
      <h4>
        可编制 {{ ready.length }} 个方向 · 待核
        {{ pairs.length - ready.length }} 个方向
      </h4>
      <div class="actions">
        <label>机位筛选<input v-model.trim="search" type="search" /></label>
        <label
          ><input v-model="missingOnly" type="checkbox" />只看待核方向</label
        ><button @click="download">导出核算明细</button>
      </div>
      <table>
        <thead>
          <tr>
            <th>方向</th>
            <th>最短可达路径</th>
            <th>备选路径</th>
            <th>待核原因</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in shown" :key="r.origin + '/' + r.destination">
            <td>{{ r.origin }} → {{ r.destination }}</td>
            <td>
              {{
                r.paths[0]
                  ? r.paths[0].minutes +
                    ' 分钟 · ' +
                    r.paths[0].nodes.join(' → ')
                  : '—'
              }}
            </td>
            <td>
              {{
                r.paths[1]
                  ? r.paths[1].minutes +
                    ' 分钟 · ' +
                    r.paths[1].nodes.join(' → ')
                  : '—'
              }}
            </td>
            <td>{{ r.reason || '—' }}</td>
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
          >待登记批次<select v-model.number="selectedBatch">
            <option v-for="i in batches" :key="i" :value="i - 1">
              {{ i }} / {{ batches }}
            </option>
          </select></label
        >
        <button @click="use">将本批可达方向填入待登记区</button>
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
