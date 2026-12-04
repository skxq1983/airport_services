<script setup lang="ts">
import type { Candidate } from './api'
defineProps<{ person?: Candidate }>()
function instant(value: string | null) {
  return value ? value.replace('T', ' ').slice(0, 19) : '待核'
}
</script>

<template>
  <section
    v-if="person?.journeys?.length"
    class="journey"
    aria-label="转场核算"
  >
    <h3>{{ person.personName }}的转场核算</h3>
    <article v-for="(leg, i) in person.journeys" :key="i">
      <strong
        >{{ i === 0 ? '进入本项' : '接续后项' }} · {{ leg.origin }} →
        {{ leg.destination }}</strong
      >
      <dl>
        <dt>最早可出发</dt>
        <dd>{{ instant(leg.readyAt) }}</dd>
        <dt>可通行时刻</dt>
        <dd>{{ instant(leg.departAt) }}</dd>
        <dt>预计抵达</dt>
        <dd>{{ instant(leg.arrivalAt) }}</dd>
        <dt>最迟到位</dt>
        <dd>{{ instant(leg.dueAt) }}</dd>
        <dt>通行依据</dt>
        <dd>{{ leg.condition }}</dd>
      </dl>
      <p
        v-if="leg.marginMinutes !== null"
        :class="leg.marginMinutes >= 0 ? 'ok' : 'late'"
      >
        {{ leg.travelMinutes }} 分钟转场 ·
        {{
          leg.marginMinutes < 0
            ? '晚到 ' + -leg.marginMinutes + ' 分钟'
            : '到位余量 ' + leg.marginMinutes + ' 分钟'
        }}
      </p>
    </article>
  </section>
</template>
<style scoped>
.journey {
  border-top: 1px solid #d7dfe2;
  margin: 14px 0;
  padding-top: 10px;
}
.journey article {
  padding: 8px 0;
}
.journey dl {
  display: grid;
  grid-template-columns: 7em 1fr;
  gap: 4px;
  font-size: 0.88rem;
}
.journey dt {
  color: #546574;
}
.journey dd {
  margin: 0;
  font-variant-numeric: tabular-nums;
}
.late {
  color: #962c23;
}
</style>
