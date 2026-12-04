-- 机位与转场
-- 同人分工重叠
-- 复核同一人员的两个有效名额，列出时间交集。
-- 核对两个名额的确认记录。
WITH occupied AS (
  SELECT a.person_id,s.slot_id,t.start_at,t.end_at,t.stand
  FROM task t JOIN slot s ON s.task_id=t.task_id JOIN assignment a ON a.slot_id=s.slot_id
  WHERE t.airport=:airport AND t.status='ACTIVE' AND t.start_at<:end AND t.end_at>:start
)
SELECT a.person_id AS 工号,a.slot_id AS 名额甲,b.slot_id AS 名额乙,
       a.stand AS 机位甲,b.stand AS 机位乙,
       GREATEST(a.start_at,b.start_at,:start) AS 重叠开始,LEAST(a.end_at,b.end_at,:end) AS 重叠结束
FROM occupied a JOIN occupied b ON b.person_id=a.person_id AND b.slot_id>a.slot_id
WHERE a.start_at<b.end_at AND b.start_at<a.end_at
ORDER BY 重叠开始,a.person_id,a.slot_id,b.slot_id
