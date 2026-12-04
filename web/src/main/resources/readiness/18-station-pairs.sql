-- 机位与转场
-- 起班机位到作业机位缺表
-- 以实际班表起点和有效任务机位查找缺失的有向通行时间。
-- 由机场核定缺失的方向，同机位也需要明确登记耗时。
WITH origins AS (
  SELECT DISTINCT r.start_stand AS stand FROM roster r JOIN person_guard p ON p.person_id=r.person_id
  WHERE p.airport=:airport AND r.start_at<:end AND r.end_at>:start
), destinations AS (
  SELECT stand,COUNT(*) AS tasks FROM task
  WHERE airport=:airport AND status='ACTIVE' AND stand IS NOT NULL AND start_at<:end AND end_at>:start
  GROUP BY stand
)
SELECT o.stand AS 起班机位,d.stand AS 作业机位,d.tasks AS 涉及任务数
FROM origins o CROSS JOIN destinations d
LEFT JOIN transfer_time t ON t.airport=:airport AND t.from_stand=o.stand AND t.to_stand=d.stand
WHERE t.minutes_needed IS NULL
ORDER BY d.tasks DESC,o.stand,d.stand
