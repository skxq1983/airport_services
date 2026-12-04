-- 任务规则
-- 外部前序缺失或迟到
-- 找出没有内部前序可用，并且外部预计完成未登记或晚于本项开始的任务。
-- 向实际负责单位核准预计完成时间。
SELECT t.task_id AS 任务,t.predecessor AS 条件,t.start_at AS 要求完成,
       e.expected_finish AS 预计完成,e.owner_unit AS 责任单位,e.observed_at AS 更新时间
FROM task t
LEFT JOIN external_prerequisite e ON e.airport=t.airport AND e.flight_id=t.flight_id AND e.condition_code=t.predecessor
WHERE t.airport=:airport AND t.status='ACTIVE' AND t.predecessor IS NOT NULL
  AND t.start_at<:end AND t.end_at>:start
  AND NOT EXISTS (SELECT 1 FROM task_flight l JOIN task prev ON prev.task_id=l.task_id
                  WHERE l.flight_id=t.flight_id AND l.active=TRUE AND prev.template_id=t.predecessor)
  AND (e.expected_finish IS NULL OR e.expected_finish>t.start_at)
ORDER BY t.start_at,t.task_id
