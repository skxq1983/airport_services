-- 名额与交班
-- 尚无跟进人的缺额
-- 列出空缺或待复核且没有跟进登记的有效名额。
-- 由调度员明确跟进人和回查时刻。
SELECT t.shift_id AS 班次,t.task_id AS 任务,t.stand AS 机位,s.role_id AS 岗位,s.slot_no AS 名额,
       t.arrive_by AS 最迟到位,CASE WHEN a.slot_id IS NULL THEN '空缺' ELSE a.review_reason END AS 原因
FROM task t JOIN slot s ON s.task_id=t.task_id
LEFT JOIN assignment a ON a.slot_id=s.slot_id LEFT JOIN gap_followup g ON g.slot_id=s.slot_id
WHERE t.airport=:airport AND t.status='ACTIVE' AND t.start_at<:end AND t.end_at>:start
  AND (a.slot_id IS NULL OR a.review_reason IS NOT NULL) AND g.slot_id IS NULL
ORDER BY t.arrive_by,t.task_id,s.role_id,s.slot_no
