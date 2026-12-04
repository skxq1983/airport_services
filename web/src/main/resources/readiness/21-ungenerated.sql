-- 航班与任务
-- 入库后暂无有效保障任务
-- 列出已登记且未撤销、暂无有效任务关联的航段及其消费进度。
-- 未消费时核对服务；已消费时核对规则及共用关联。
SELECT f.flight_no AS 航班,f.flight_id AS 航段,f.direction AS 方向,f.stand AS 机位,
       f.operation_date AS 运行日,f.revision AS 接入版本,COALESCE(c.applied_revision,0) AS 已消费版本
FROM flight_current f LEFT JOIN engine_cursor c ON c.flight_id=f.flight_id
WHERE f.airport=:airport AND f.status<>'CANCELLED' AND f.operation_date>=DATE(:start) AND f.operation_date<DATE(:end)
  AND NOT EXISTS (SELECT 1 FROM task_flight l JOIN task t ON t.task_id=l.task_id
                  WHERE l.flight_id=f.flight_id AND l.active=TRUE AND t.status='ACTIVE')
ORDER BY f.operation_date,f.flight_no,f.flight_id
