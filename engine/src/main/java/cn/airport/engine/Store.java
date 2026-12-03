package cn.airport.engine;

import java.util.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

@Component
class Store {
    final JdbcTemplate db;
    Store(JdbcTemplate db) {this.db=db;}
    Map<String,Object> one(String sql,Object... args) {
        var rows=db.queryForList(sql,args);
        return rows.isEmpty()?null:rows.getFirst();
    }
    Map<String,Object> need(String sql,Object... args) {
        var row=one(sql,args);
        if(row==null) throw DomainError.missing();
        return row;
    }
    void lockAirport(String airport) {
        db.update("INSERT INTO schedule_guard(airport) VALUES(?) ON DUPLICATE KEY UPDATE airport=airport",airport);
        need("SELECT schedule_version FROM schedule_guard WHERE airport=? FOR UPDATE",airport);
    }
    void changed(String airport) {
        db.update("UPDATE schedule_guard SET schedule_version=schedule_version+1 WHERE airport=?",airport);
    }
    void operator(String airport,String actor) {
        if(one("SELECT operator_id FROM engine_operator WHERE airport=? AND operator_id=? AND UTC_TIMESTAMP()>=valid_from AND UTC_TIMESTAMP()<valid_until",airport,actor)==null)
            throw new DomainError(403,"无该机场有效调度授权");
    }
    Map<String,Object> target(String airport,String slot) {
        return need("""
            SELECT t.*,s.slot_id,s.role_id,s.slot_version,a.person_id,a.review_reason
            FROM slot s JOIN task t ON t.task_id=s.task_id LEFT JOIN assignment a ON a.slot_id=s.slot_id
            WHERE s.slot_id=? AND t.airport=?
            """,slot,airport);
    }
    void history(String slot,String oldPerson,String person,String actor,String action,String reason,String id) {
        db.update("INSERT INTO decision_history VALUES(?,?,?,?,?,UTC_TIMESTAMP(6),?,?)",id,slot,oldPerson,person,actor,reason,action);
    }
    void log(String airport,String operator,String kind,String target,String detail) {
        db.update("INSERT INTO engine_operation(airport,operator_id,kind,target_id,detail,created_at) VALUES(?,?,?,?,?,UTC_TIMESTAMP(6))",
            airport,operator,kind,target,detail);
    }
    void issue(String kind,String detail) {
        db.update("""
            INSERT INTO engine_issue(fingerprint,kind,detail,seen_at) VALUES(?,?,?,UTC_TIMESTAMP(6))
            ON DUPLICATE KEY UPDATE seen_at=UTC_TIMESTAMP(6)
            """,Values.sha(kind+"|"+detail),kind,detail.length()>400?detail.substring(0,400):detail);
    }
}
