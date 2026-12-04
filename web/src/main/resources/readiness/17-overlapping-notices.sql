-- 机位与转场
-- 同向通行通知重叠
-- 核对同方向同一时段同时生效的两条通知。
-- 封闭优先，多条临时时长同时生效时取较长值。
SELECT a.from_stand AS 起点,a.to_stand AS 终点,
       GREATEST(a.starts_at,b.starts_at,:start) AS 重叠开始,LEAST(a.ends_at,b.ends_at,:end) AS 重叠结束,
       a.notice AS 第一条,b.notice AS 第二条,a.minutes_needed AS 第一条分钟,b.minutes_needed AS 第二条分钟
FROM transfer_window a JOIN transfer_window b ON b.airport=a.airport
  AND b.from_stand=a.from_stand AND b.to_stand=a.to_stand AND b.starts_at>a.starts_at
WHERE a.airport=:airport AND b.starts_at<a.ends_at
  AND GREATEST(a.starts_at,b.starts_at,:start)<LEAST(a.ends_at,b.ends_at,:end)
ORDER BY 重叠开始,a.from_stand,a.to_stand
