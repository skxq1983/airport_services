export type User = {
  name: string
  airport: string
  shift: string
  role: string
  canDispatch: boolean
}
export type Flight = {
  flightId: string
  flightNo: string
  direction: string
  operationDate: string
  stand: string
  status: string
  revision: number
  appliedRevision: number
  scheduledAt: string
  estimatedAt: string | null
  updatedAt: string
}
export type Task = {
  taskId: string
  flightId: string
  flightNo: string
  templateId: string
  taskVersion: number
  stand: string
  status: string
  flightRevision: number
  currentRevision: number
  shiftId: string
  startAt: string
  endAt: string
  arriveBy: string
  required: number
  assigned: number
  missing: number
  predecessor: string | null
  ruleVersion: number
}
export type Slot = {
  slotId: string
  roleId: string
  slotNo: number
  slotVersion: number
  personId: string | null
  personName: string | null
  operatorId: string | null
  decisionId: string | null
  confirmedAt: string | null
  reviewReason: string | null
  owner: string | null
  dueAt: string | null
  offeredTo: string | null
  followupReason: string | null
}
export type Detail = Task & { slots: Slot[] }
export type Journey = {
  origin: string
  destination: string
  readyAt: string
  departAt: string | null
  arrivalAt: string | null
  dueAt: string
  travelMinutes: number | null
  marginMinutes: number | null
  condition: string
}
export type Candidate = {
  journeys?: Journey[]
  personId: string
  personName: string
  eligible: boolean
  reason: string
  idleMinutes: number | null
}
export type RecordRow = {
  decisionId: string
  slotId: string
  taskId: string
  flightNo: string
  roleId: string
  personId: string | null
  personName: string | null
  oldPersonId: string | null
  operatorId: string
  decidedAt: string
  reason: string
  action: string
}
type LedgerSeat = {
  slotId: string
  taskId: string
  taskStatus: string
  roleId: string
  personId: string | null
  reviewReason: string | null
  followupOwner: string | null
  offeredTo: string | null
}
export type Ledger = {
  shiftId: string
  assigned: number
  required: number
  missing: number
  snapshotId?: string
  recordedAt?: string
  operatorId?: string
  seats?: LedgerSeat[]
  byRole: {
    roleId: string
    required: number
    assigned: number
    missing: number
  }[]
}
export type Page<T> = { items: T[]; nextCursor: string | null }
export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
  }
}
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch('/api/v1/' + path, {
    ...init,
    credentials: 'same-origin',
    headers: {
      Accept: 'application/json',
      'X-Requested-With': 'dispatch-web',
      ...init.headers,
    },
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    if (res.status === 401)
      window.dispatchEvent(new Event('dispatch-session-expired'))
    throw new ApiError(
      res.status,
      data.message ||
        data.reason ||
        data.detail ||
        data.error ||
        '请求失败 · ' + res.status,
    )
  }
  return data as T
}
export function encodeLogin(name: string, password: string) {
  return (
    'Basic ' +
    btoa(
      Array.from(new TextEncoder().encode(name + ':' + password), (b) =>
        String.fromCharCode(b),
      ).join(''),
    )
  )
}
export function makeQuery(values: Record<string, string>): string {
  const q = new URLSearchParams()
  for (const [key, v] of Object.entries(values)) if (v) q.set(key, v)
  return q.toString() ? '?' + q : ''
}
export function displayTime(value: string | null | undefined, full = false) {
  if (!value) return '—'
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return value
  const iso = d.toISOString()
  return full ? iso.slice(0, 10) + ' ' + iso.slice(11, 16) : iso.slice(11, 16)
}
export function message(error: unknown) {
  return error instanceof Error ? error.message : '操作未完成，请刷新重试'
}
export function newKey() {
  const b = new Uint8Array(16)
  crypto.getRandomValues(b)
  return Array.from(b, (v) => v.toString(16).padStart(2, '0')).join('')
}
export const statusNames: Record<string, string> = {
  ACTIVE: '可调度',
  REVIEW: '待复核',
  CANCELLED: '已撤销',
  SCHEDULED: '计划',
  DELAYED: '延误',
  ARR: '进港',
  DEP: '出港',
  CONFIRM: '确认分工',
  REASSIGN: '换派',
  CANCEL: '撤销',
}
