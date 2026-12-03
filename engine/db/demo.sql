-- Synthetic acceptance fixtures only. Load into a new database after engine.sql.
INSERT IGNORE INTO schedule_guard(airport) VALUES ('SIM');
INSERT IGNORE INTO engine_operator VALUES
 ('SIM','dispatcher','2020-01-01','2099-01-01'),('SIM','relief','2020-01-01','2099-01-01');
INSERT IGNORE INTO task_rule VALUES
 ('SIM','ARR','GROUND',1,'2020-01-01','2099-01-01','2020-01-01',0,30,0,'LOAD',1,NULL),
 ('SIM','DEP','GROUND',1,'2020-01-01','2099-01-01','2020-01-01',0,30,0,'LOAD',1,NULL);
INSERT IGNORE INTO person_guard VALUES ('P01','SIM','李明'),('P02','SIM','周宁'),('P03','SIM','陈平');
INSERT IGNORE INTO roster VALUES
 ('P01','2026-12-03 00:00:00','2026-12-04 00:00:00','A01'),
 ('P02','2026-12-03 06:00:00','2026-12-04 00:00:00','A01'),
 ('P03','2026-12-03 07:00:00','2026-12-04 00:00:00','A03'),
 ('P01','2026-12-04 00:00:00','2026-12-05 00:00:00','A01'),
 ('P02','2026-12-04 06:00:00','2026-12-05 00:00:00','A01');
INSERT IGNORE INTO qualification VALUES
 ('P01','LOAD','2020-01-01','2099-01-01'),('P02','LOAD','2020-01-01','2099-01-01'),
 ('P03','OTHER','2020-01-01','2099-01-01');
INSERT IGNORE INTO transfer_time VALUES
 ('SIM','A01','A01',0),('SIM','A02','A02',0),('SIM','A03','A03',0),
 ('SIM','A02','A01',15),('SIM','A01','A02',8),('SIM','A01','A03',7),
 ('SIM','A03','A01',9),('SIM','A02','A03',5),('SIM','A03','A02',6);
