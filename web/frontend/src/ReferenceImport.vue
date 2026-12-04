<script setup lang="ts">
import { onMounted, ref, computed, watch } from 'vue'
import { api, ApiError, message, newKey } from './api'
import ColumnMapping from './ColumnMapping.vue'
import RoadBuilder from './RoadBuilder.vue'
import RotationBuilder from './RotationBuilder.vue'
type Column = {
  name: string
  title: string
  hint: string
  optional: boolean
  key: boolean
}
type Schema = {
  correctable: boolean
  id: string
  title: string
  purpose: string
  columns: Column[]
}
type Summary = {
  updated: number
  preview: string
  inserted: number
  identical: number
  checkedAssignments: number
  committed: boolean
  rows: {
    line: number
    result: string
    changes?: {
      field: string
      label: string
      before: string | null
      after: string | null
    }[]
  }[]
}
const schemas = ref<Schema[]>([]),
  type = ref(''),
  csv = ref(''),
  preview = ref<Summary | null>(null)
const busy = ref(false),
  error = ref(''),
  expanded = ref(false),
  filename = ref('')
const schema = computed(() => schemas.value.find((s) => s.id === type.value))
const mode = ref('ADD'),
  reason = ref('')
type Receipt = {
  operator: string
  request: string
  recordedAt: string
  result: Summary
}
const receiptKey = ref(''),
  receiptInfo = ref<Receipt | null>(null),
  receiptMessage = ref(''),
  finding = ref(false)
async function findReceipt() {
  if (finding.value || !receiptKey.value.trim()) return
  finding.value = true
  receiptInfo.value = null
  receiptMessage.value = ''
  try {
    receiptInfo.value = await api<Receipt>(
      'reference/receipts/' + encodeURIComponent(receiptKey.value.trim()),
    )
  } catch (e) {
    receiptMessage.value =
      e instanceof ApiError && e.status === 404
        ? '本账号尚无该编号的登记回执，请核对编号或稍后重查。'
        : message(e)
  } finally {
    finding.value = false
  }
}
let key = ''
let revision = 0
function invalidate() {
  revision++
  preview.value = null
  error.value = ''
  key = ''
}
watch(type, () => {
  mode.value = 'ADD'
  reason.value = ''
  csv.value = ''
  filename.value = ''
  invalidate()
})
watch([csv, mode, reason], invalidate, { flush: 'sync' })
onMounted(async () => {
  try {
    schemas.value = await api<Schema[]>('reference/catalog')
    type.value = schemas.value[0]?.id || ''
  } catch (err) {
    if (!(err instanceof ApiError && err.status === 403))
      error.value = message(err)
  }
})
function usePrepared(text: string) {
  csv.value = text
  filename.value = '已转换的资料'
}
async function fileChanged(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  invalidate()
  const ticket = revision
  try {
    if (file.size > 1400000) throw Error('文件过大，请分批登记')
    const text = new TextDecoder('utf-8', { fatal: true }).decode(
      await file.arrayBuffer(),
    )
    if (ticket === revision) {
      csv.value = text
      filename.value = file.name
    }
  } catch (err) {
    if (ticket === revision) error.value = message(err)
  }
}
function template() {
  if (!schema.value) return
  const blob = new Blob(
    ['\uFEFF', schema.value.columns.map((x) => x.name).join(',') + '\r\n'],
    { type: 'text/csv;charset=utf-8' },
  )
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = type.value + '.csv'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 4000)
}
async function submit(commit: boolean) {
  if (busy.value || !csv.value.trim() || (commit && !preview.value)) return
  busy.value = true
  error.value = ''
  const ticket = revision
  if (!commit) {
    preview.value = null
    key = newKey()
  }
  try {
    const body = {
      type: type.value,
      csv: csv.value,
      ...(mode.value === 'CORRECT'
        ? { mode: mode.value, reason: reason.value }
        : {}),
      ...(commit ? { preview: preview.value!.preview } : {}),
    }
    if (commit) {
      receiptKey.value = key
      receiptInfo.value = null
      receiptMessage.value = ''
    }
    const result = await api<Summary>(
      'reference/' + (commit ? 'commit' : 'preview'),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
        body: JSON.stringify(body),
      },
    )
    if (ticket === revision) preview.value = result
  } catch (err) {
    if (ticket === revision) {
      error.value = message(err)
      if (err instanceof ApiError && err.status === 409) preview.value = null
    }
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <section v-if="schemas.length || error" class="card ref-import">
    <button
      v-if="schemas.length"
      @click="expanded = !expanded"
      :aria-expanded="expanded"
    >
      基础资料登记
    </button>
    <p v-if="error" role="alert">{{ error }}</p>
    <div v-if="expanded && schema">
      <details>
        <summary>按操作编号核实资料登记</summary>
        <p>网络中断后可用同一值班账号查回原回执。</p>
        <label
          >操作编号<input v-model.trim="receiptKey" maxlength="100"
        /></label>
        <button @click="findReceipt" :disabled="finding || !receiptKey">
          查询回执
        </button>
        <p v-if="receiptMessage" role="status">{{ receiptMessage }}</p>
        <template v-if="receiptInfo"
          ><h4>{{ receiptInfo.recordedAt }} · {{ receiptInfo.operator }}</h4>
          <p>
            新增 {{ receiptInfo.result.inserted }} 行 · 更正
            {{ receiptInfo.result.updated || 0 }} 行 · 已有一致
            {{ receiptInfo.result.identical }} 行
          </p></template
        >
      </details>
      <label
        >资料种类<select v-model="type" :disabled="busy">
          <option v-for="s in schemas" :key="s.id" :value="s.id">
            {{ s.title }}
          </option>
        </select></label
      >
      <p>{{ schema.purpose }}</p>
      <label v-if="schema.correctable"
        >资料操作<select v-model="mode" :disabled="busy">
          <option value="ADD">登记新行</option>
          <option value="CORRECT">更正已有资料</option>
        </select></label
      >
      <label v-if="mode === 'CORRECT'"
        >更正依据<input
          v-model.trim="reason"
          maxlength="160"
          :disabled="busy"
          required
      /></label>
      <details>
        <summary>按机场原表列名转换</summary>
        <ColumnMapping
          :schema="schema.columns"
          :kind="schema.id"
          @ready="usePrepared"
        />
      </details>
      <details v-if="type === 'TRANSIT'">
        <summary>从机场路网编制转场分钟</summary>
        <RoadBuilder @ready="usePrepared" />
      </details>
      <details v-if="type === 'ROSTER'">
        <summary>从轮班周期编制班表</summary>
        <RotationBuilder @ready="usePrepared" />
      </details>
      <details>
        <summary>查看文件列和填写要求</summary>
        <table>
          <thead>
            <tr>
              <th>列名</th>
              <th>业务含义</th>
              <th>取值</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="c in schema.columns" :key="c.name">
              <td>{{ c.name }}</td>
              <td>
                {{ c.title }}{{ c.optional ? '（可空）' : ''
                }}{{ c.key ? ' · 业务键' : '' }}
              </td>
              <td>{{ c.hint }}</td>
            </tr>
          </tbody>
        </table>
      </details>
      <div class="actions">
        <button @click="template">下载空表</button>
        <label
          >选择 UTF-8 CSV<input
            type="file"
            accept=".csv,text/csv"
            @change="fileChanged"
            :disabled="busy"
        /></label>
      </div>
      <label
        >{{ filename || '粘贴含表头的资料'
        }}<textarea rows="5" v-model="csv" :disabled="busy"></textarea>
      </label>
      <button
        @click="submit(false)"
        :disabled="
          busy || !csv.trim() || (mode === 'CORRECT' && !reason.trim())
        "
      >
        预检资料
      </button>
      <section v-if="preview" aria-live="polite">
        <p v-if="receiptKey">最近提交编号 {{ receiptKey }}</p>
        <h3>{{ preview.committed ? '登记回执' : '预检结果' }}</h3>
        <p>
          {{ preview.inserted }} 行{{
            preview.committed ? '已登记' : '拟登记'
          }}
          · 更正 {{ preview.updated }} 行 ·
          {{ preview.identical }} 行与原资料一致 · 已保护
          {{ preview.checkedAssignments }} 个有效分工
        </p>
        <details>
          <summary>逐行查看</summary>
          <ul>
            <li v-for="row in preview.rows" :key="row.line">
              第 {{ row.line }} 行 · {{ row.result }}
              <div v-for="change in row.changes" :key="change.field">
                {{ change.label }}：{{ change.before ?? '空' }} →
                {{ change.after ?? '空' }}
              </div>
            </li>
          </ul>
        </details>
        <button
          v-if="!preview.committed"
          class="primary"
          @click="submit(true)"
          :disabled="busy"
        >
          确认登记
        </button>
      </section>
    </div>
  </section>
</template>
<style scoped>
.ref-import {
  margin-bottom: 16px;
}
.ref-import textarea {
  width: 100%;
  font-family: monospace;
  margin-bottom: 8px;
}
.ref-import details {
  margin: 10px 0;
}
.ref-import ul {
  max-height: 15em;
  overflow: auto;
}
</style>
