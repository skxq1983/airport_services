-- MySQL 8.4, UTC. One database per installation; apply in file order after ingest.sql.
CREATE TABLE IF NOT EXISTS schedule_guard (
 airport VARCHAR(8) PRIMARY KEY, schedule_version BIGINT NOT NULL DEFAULT 0
) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_bin;
CREATE TABLE IF NOT EXISTS engine_operator (
 airport VARCHAR(8) NOT NULL, operator_id VARCHAR(64) NOT NULL,
 valid_from DATETIME NOT NULL, valid_until DATETIME NOT NULL,
 PRIMARY KEY (airport,operator_id), CHECK(valid_from<valid_until)
) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_bin;
CREATE TABLE IF NOT EXISTS task_rule (
 airport VARCHAR(8) NOT NULL, direction VARCHAR(3) NOT NULL, template_id VARCHAR(24) NOT NULL,
 version_no INT NOT NULL, valid_from DATETIME NOT NULL, valid_until DATETIME NOT NULL,
 published_at DATETIME NOT NULL, start_offset INT NOT NULL, duration_min INT NOT NULL,
 arrive_offset INT NOT NULL, role_id VARCHAR(24) NOT NULL, capacity INT NOT NULL,
 predecessor VARCHAR(24) NULL, PRIMARY KEY(airport,direction,template_id,version_no,role_id),
 CHECK(duration_min>0 AND capacity BETWEEN 1 AND 50 AND valid_from<valid_until AND arrive_offset<=0)
) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_bin;
CREATE TABLE IF NOT EXISTS person_guard (
 person_id VARCHAR(64) PRIMARY KEY, airport VARCHAR(8) NOT NULL, person_name VARCHAR(80) NOT NULL
) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_bin;
CREATE TABLE IF NOT EXISTS roster (
 person_id VARCHAR(64) NOT NULL, start_at DATETIME NOT NULL, end_at DATETIME NOT NULL, start_stand VARCHAR(32) NOT NULL,
 PRIMARY KEY(person_id,start_at), FOREIGN KEY(person_id) REFERENCES person_guard(person_id), CHECK(start_at<end_at)
) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_bin;
CREATE TABLE IF NOT EXISTS qualification (
 person_id VARCHAR(64) NOT NULL, role_id VARCHAR(24) NOT NULL, valid_from DATETIME NOT NULL, valid_until DATETIME NOT NULL,
 PRIMARY KEY(person_id,role_id,valid_from), FOREIGN KEY(person_id) REFERENCES person_guard(person_id), CHECK(valid_from<valid_until)
) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_bin;
CREATE TABLE IF NOT EXISTS absence (
 person_id VARCHAR(64) NOT NULL, start_at DATETIME NOT NULL, end_at DATETIME NOT NULL, reason VARCHAR(300) NOT NULL,
 PRIMARY KEY(person_id,start_at,end_at), FOREIGN KEY(person_id) REFERENCES person_guard(person_id), CHECK(start_at<end_at)
) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_bin;
CREATE TABLE IF NOT EXISTS transfer_time (
 airport VARCHAR(8) NOT NULL, from_stand VARCHAR(32) NOT NULL, to_stand VARCHAR(32) NOT NULL, minutes_needed INT NOT NULL,
 PRIMARY KEY(airport,from_stand,to_stand), CHECK(minutes_needed>=0)
) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_bin;
CREATE TABLE IF NOT EXISTS engine_cursor (
 flight_id VARCHAR(64) PRIMARY KEY, applied_revision BIGINT NOT NULL, last_event_id VARCHAR(36) NULL
) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_bin;
CREATE TABLE IF NOT EXISTS engine_inbox (
 event_id VARCHAR(36) PRIMARY KEY, flight_id VARCHAR(64) NOT NULL, revision BIGINT NOT NULL,
 applied_at DATETIME(6) NOT NULL, UNIQUE KEY(flight_id,revision)
) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_bin;
CREATE TABLE IF NOT EXISTS engine_issue (
 id BIGINT AUTO_INCREMENT PRIMARY KEY, fingerprint CHAR(64) NOT NULL UNIQUE,
 kind VARCHAR(32) NOT NULL, detail VARCHAR(400) NOT NULL, seen_at DATETIME(6) NOT NULL
) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_bin;
CREATE TABLE IF NOT EXISTS engine_pending(
 event_id VARCHAR(36) PRIMARY KEY, airport VARCHAR(8) NOT NULL, flight_id VARCHAR(64) NOT NULL,
 revision BIGINT NOT NULL, next_try DATETIME NOT NULL, KEY(next_try)
) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_bin;
CREATE TABLE IF NOT EXISTS task (
 task_id VARCHAR(96) PRIMARY KEY, flight_id VARCHAR(64) NOT NULL, airport VARCHAR(8) NOT NULL,
 template_id VARCHAR(24) NOT NULL, task_version BIGINT NOT NULL, rule_version INT NOT NULL,
 stand VARCHAR(32) NULL, start_at DATETIME NOT NULL, end_at DATETIME NOT NULL, arrive_by DATETIME NOT NULL,
 status VARCHAR(16) NOT NULL, flight_revision BIGINT NOT NULL, shift_id VARCHAR(32) NOT NULL,
 predecessor VARCHAR(24) NULL, UNIQUE KEY(flight_id,template_id), KEY(airport,shift_id,start_at)
) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_bin;
CREATE TABLE IF NOT EXISTS slot (
 slot_id VARCHAR(128) PRIMARY KEY, task_id VARCHAR(96) NOT NULL, role_id VARCHAR(24) NOT NULL,
 slot_no SMALLINT NOT NULL, slot_version BIGINT NOT NULL, UNIQUE KEY(task_id,role_id,slot_no),
 FOREIGN KEY(task_id) REFERENCES task(task_id)
) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_bin;
-- Explicit airport-confirmed pairing. Flight numbers or adjacent times alone never imply shared work.
CREATE TABLE IF NOT EXISTS shared_work (
 airport VARCHAR(8) NOT NULL, flight_id VARCHAR(64) NOT NULL, template_id VARCHAR(24) NOT NULL,
 instance_id VARCHAR(48) NOT NULL, anchor_flight VARCHAR(64) NOT NULL, PRIMARY KEY(airport,flight_id,template_id)
) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_bin;
CREATE TABLE IF NOT EXISTS task_flight (
 task_id VARCHAR(96) NOT NULL, flight_id VARCHAR(64) NOT NULL, applied_revision BIGINT NOT NULL, active BOOLEAN NOT NULL,
 PRIMARY KEY(task_id,flight_id), KEY(flight_id), FOREIGN KEY(task_id) REFERENCES task(task_id)
) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_bin;
CREATE TABLE IF NOT EXISTS rule_finish_limit (
 airport VARCHAR(8) NOT NULL, template_id VARCHAR(24) NOT NULL, version_no INT NOT NULL,
 offset_minutes INT NOT NULL, PRIMARY KEY(airport,template_id,version_no)
) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_bin;
CREATE TABLE IF NOT EXISTS qualification_stand (
 person_id VARCHAR(64) NOT NULL, role_id VARCHAR(24) NOT NULL, stand VARCHAR(32) NOT NULL,
 PRIMARY KEY(person_id,role_id,stand), FOREIGN KEY(person_id) REFERENCES person_guard(person_id)
) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_bin;
CREATE TABLE IF NOT EXISTS assignment (
 slot_id VARCHAR(128) PRIMARY KEY, person_id VARCHAR(64) NOT NULL, operator_id VARCHAR(64) NOT NULL,
 confirmed_at DATETIME(6) NOT NULL, decision_id CHAR(36) NOT NULL UNIQUE, review_reason VARCHAR(160) NULL,
 KEY(person_id), FOREIGN KEY(slot_id) REFERENCES slot(slot_id), FOREIGN KEY(person_id) REFERENCES person_guard(person_id)
) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_bin;
CREATE TABLE IF NOT EXISTS decision_history (
 decision_id CHAR(36) PRIMARY KEY, slot_id VARCHAR(128) NOT NULL, old_person_id VARCHAR(64) NULL,
 person_id VARCHAR(64) NULL, operator_id VARCHAR(64) NOT NULL, decided_at DATETIME(6) NOT NULL,
 reason VARCHAR(300) NOT NULL, action VARCHAR(24) NOT NULL, KEY(slot_id,decided_at)
) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_bin;
CREATE TABLE IF NOT EXISTS gap_followup (
 slot_id VARCHAR(128) PRIMARY KEY, owner VARCHAR(64) NOT NULL, due_at DATETIME NOT NULL, reason VARCHAR(300) NOT NULL,
 offered_to VARCHAR(64) NULL, offered_by VARCHAR(64) NULL, FOREIGN KEY(slot_id) REFERENCES slot(slot_id)
) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_bin;
CREATE TABLE IF NOT EXISTS command_receipt (
 airport VARCHAR(8) NOT NULL, operator_id VARCHAR(64) NOT NULL, request_id VARCHAR(100) NOT NULL,
 digest CHAR(64) NOT NULL, response_json JSON NOT NULL, created_at DATETIME(6) NOT NULL,
 PRIMARY KEY(airport,operator_id,request_id)
) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_bin;
CREATE TABLE IF NOT EXISTS engine_operation (
 operation_id BIGINT AUTO_INCREMENT PRIMARY KEY, airport VARCHAR(8) NOT NULL, operator_id VARCHAR(64) NOT NULL,
 kind VARCHAR(32) NOT NULL, target_id VARCHAR(128) NOT NULL, detail VARCHAR(350) NOT NULL, created_at DATETIME(6) NOT NULL
) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_bin;
CREATE TABLE IF NOT EXISTS ledger_snapshot (
 snapshot_id CHAR(36) PRIMARY KEY, airport VARCHAR(8) NOT NULL, shift_id VARCHAR(32) NOT NULL,
 recorded_at DATETIME(6) NOT NULL, operator_id VARCHAR(64) NOT NULL, payload JSON NOT NULL,
 KEY(airport,shift_id,recorded_at)
) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_bin;
CREATE TABLE IF NOT EXISTS external_prerequisite (
 airport VARCHAR(8) NOT NULL, flight_id VARCHAR(64) NOT NULL, condition_code VARCHAR(24) NOT NULL,
 expected_finish DATETIME NULL, observed_at DATETIME NOT NULL, owner_unit VARCHAR(80) NOT NULL,
 PRIMARY KEY(airport,flight_id,condition_code)
) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_bin;
CREATE TABLE IF NOT EXISTS idle_basis (
 person_id VARCHAR(64) NOT NULL, roster_start DATETIME NOT NULL, shift_start_known BOOLEAN NOT NULL,
 PRIMARY KEY(person_id,roster_start), FOREIGN KEY(person_id,roster_start) REFERENCES roster(person_id,start_at)
) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_bin;
