-- 人员与资质
-- 空闲排序起点待核
-- 列出明确登记为起点待核的值班区间。
-- 补核起班时刻依据；候选排序缺少依据时由调度员复核。
SELECT p.person_name AS 姓名, p.person_id AS 工号,
       r.start_at AS 班表起点, r.end_at AS 班表终点, r.start_stand AS 起班机位
FROM idle_basis i
JOIN person_guard p ON p.person_id = i.person_id
JOIN roster r ON r.person_id = i.person_id AND r.start_at = i.roster_start
WHERE p.airport = :airport AND i.shift_start_known = FALSE
  AND r.start_at < :end AND r.end_at > :start
ORDER BY r.start_at, p.person_id
