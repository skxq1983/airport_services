<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import {
  convertTable,
  readTable,
  matchColumns,
  guessDelimiter,
  saveFile,
  encodeTable,
} from './airportFiles'
import type {
  Binding,
  Dialect,
  InputColumn,
  FileCell,
  Conversion,
} from './airportFiles'
const props = defineProps<{ schema: InputColumn[]; kind: string }>()
const emit = defineEmits<{ ready: [text: string] }>()
const source = ref(''),
  dialect = ref<Dialect>(','),
  offset = ref('+08:00'),
  title = ref('')
const data = ref<FileCell[]>([]),
  bindings = ref<Binding[]>([]),
  error = ref(''),
  result = ref<Conversion | null>(null)
const header = computed(() => data.value[0]?.values || [])
const page = ref(0)
const preview = computed(
  () => result.value?.rows.slice(page.value * 10, page.value * 10 + 10) || [],
)
let ticket = 0
function clear() {
  result.value = null
  page.value = 0
}
function parse() {
  clear()
  error.value = ''
  data.value = []
  bindings.value = []
  if (!source.value) return
  try {
    data.value = readTable(source.value, dialect.value)
    bindings.value = matchColumns(props.schema, data.value[0].values)
  } catch (e) {
    error.value = e instanceof Error ? e.message : '无法解析表格'
  }
}
watch([dialect, () => props.kind], parse)
watch([bindings, offset], clear, { deep: true })
async function choose(event: Event) {
  const input = event.target as HTMLInputElement,
    file = input.files?.[0]
  input.value = ''
  if (!file) return
  const id = ++ticket
  try {
    if (file.size > 1400000) throw Error('文件过大，请分批处理')
    const text = new TextDecoder('utf-8', { fatal: true }).decode(
      await file.arrayBuffer(),
    )
    if (id !== ticket) return
    source.value = text
    title.value = file.name
    dialect.value = guessDelimiter(text)
    parse()
  } catch (e) {
    if (id === ticket) {
      data.value = []
      source.value = ''
      clear()
      error.value = e instanceof Error ? e.message : '读取失败'
    }
  }
}
function run() {
  clear()
  result.value = convertTable(
    data.value,
    props.schema,
    bindings.value,
    offset.value,
  )
}
function issues() {
  if (!result.value) return
  saveFile(
    '资料转换问题.csv',
    encodeTable(
      [
        ['原文件行', '目标字段', '问题'],
        ...result.value.errors.map((x) => [String(x.line), x.column, x.issue]),
      ],
      true,
    ),
  )
}
</script>
<template>
  <section class="mapping">
    <h3>对应机场表格的列</h3>
    <p>
      选择包含表头的 UTF-8
      文件。对应好字段后可预览，确认使用时才会填入待登记区。
    </p>
    <div class="actions">
      <label
        >机场原表<input type="file" accept=".csv,.tsv,.txt" @change="choose"
      /></label>
      <label
        >分隔符<select v-model="dialect">
          <option value=",">逗号</option>
          <option :value="'\t'">制表符</option>
          <option value=";">分号</option>
        </select></label
      >
      <label
        >原表当地时间偏移<input v-model.trim="offset" placeholder="+08:00"
      /></label>
    </div>
    <p v-if="error" role="alert">{{ error }}</p>
    <template v-if="data.length">
      <p>{{ title }} · {{ data.length - 1 }} 行资料</p>
      <table>
        <thead>
          <tr>
            <th>目标字段</th>
            <th>原表列</th>
            <th>固定值</th>
            <th>转换方式</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(b, i) in bindings" :key="b.target">
            <td>
              {{ schema[i].title
              }}<small
                >{{ b.target }}{{ schema[i].optional ? ' · 可空' : '' }}</small
              >
            </td>
            <td>
              <select v-model="b.source">
                <option :value="null">使用固定值或留空</option>
                <option v-for="(name, col) in header" :key="col" :value="col">
                  {{ col + 1 }} · {{ name }}
                </option>
              </select>
            </td>
            <td>
              <input
                v-model="b.constant"
                :disabled="b.source !== null"
                :aria-label="schema[i].title + '固定值'"
              />
            </td>
            <td>
              <select v-model="b.convert">
                <option value="none">保留原值</option>
                <option value="localTime">当地日期时间</option>
                <option value="direction">进港 / 离港</option>
                <option value="flag">是 / 否</option>
              </select>
              <label
                ><input type="checkbox" v-model="b.trim" />修剪两端空格</label
              >
            </td>
          </tr>
        </tbody>
      </table>
      <button @click="run">预览转换结果</button>
    </template>
    <template v-if="result">
      <template v-if="result.errors.length"
        ><h4>{{ result.errors.length }} 个待核字段</h4>
        <ul>
          <li v-for="(issue, i) in result.errors.slice(0, 12)" :key="i">
            第 {{ issue.line }} 行 · {{ issue.column }} · {{ issue.issue }}
          </li>
        </ul>
        <button @click="issues">导出全部问题</button></template
      >
      <template v-else
        ><h4>{{ result.rows.length }} 条可进入预检</h4>
        <div class="table-scroll">
          <table>
            <thead>
              <tr>
                <th v-for="c in schema" :key="c.name">{{ c.title }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(row, i) in preview" :key="i">
                <td v-for="(cell, j) in row" :key="j">{{ cell || '—' }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div class="actions">
          <button :disabled="page === 0" @click="page--">上一页</button>
          <span>第 {{ page + 1 }} 页</span
          ><button
            :disabled="(page + 1) * 10 >= result.rows.length"
            @click="page++"
          >
            下一页
          </button>
          <button class="primary" @click="emit('ready', result.csv)">
            使用此结果
          </button>
        </div>
      </template>
    </template>
  </section>
</template>
<style scoped>
.mapping {
  margin: 12px 0;
  padding: 12px;
  background: #f3f7f8;
}
.table-scroll {
  overflow: auto;
}
.mapping th,
.mapping td {
  vertical-align: top;
}
.mapping td input {
  max-width: 12em;
}
</style>
