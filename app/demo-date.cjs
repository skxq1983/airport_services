'use strict';
const DAY_MS = 24 * 60 * 60 * 1000;
const BEIJING_OFFSET = 8 * 60 * 60 * 1000;
const dateOnly = /^\d{4}-\d{2}-\d{2}$/;
const timestamp =
  /^(\d{4}-\d{2}-\d{2})(T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2}))$/;
const identityOrText =
  /^(?:id|name|number|leg|actor|owner|team|role|stand|reason|detail|note|flightNumbers|dependsOn)$|(?:Id|Ids|Name|Stand)$/;

function dayNumber(day) {
  if (typeof day !== 'string' || !dateOnly.test(day)) throw new Error('演示运行日格式无效');
  const n = Date.parse(day + 'T00:00:00Z');
  if (!Number.isFinite(n) || new Date(n).toISOString().slice(0, 10) !== day)
    throw new Error('演示运行日不存在');
  return n;
}
function nextDemoDay(now = new Date()) {
  return new Date(now.getTime() + BEIJING_OFFSET + DAY_MS).toISOString().slice(0, 10);
}
function demoForDay(seed, targetDay) {
  const firstDay = seed.flights.map((f) => f.date).sort()[0];
  const shift = dayNumber(targetDay) - dayNumber(firstDay);
  function newDay(day) {
    return new Date(dayNumber(day) + shift).toISOString().slice(0, 10);
  }
  function moved(value, field) {
    if (Array.isArray(value)) return value.map((item) => moved(item, field));
    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [key, moved(item, key)])
      );
    }
    if (typeof value !== 'string' || identityOrText.test(field || '')) return value;
    if (dateOnly.test(value)) return newDay(value);
    const matched = timestamp.exec(value);
    return matched ? newDay(matched[1]) + matched[2] : value;
  }
  return moved(seed);
}
module.exports = { demoForDay, nextDemoDay };
