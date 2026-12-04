package cn.airport.engine;

import static cn.airport.engine.Values.*;
import java.time.ZoneOffset;
import java.util.*;
import org.springframework.stereotype.Component;
import tools.jackson.databind.ObjectMapper;

@Component
class Ledger {
    private final Store s;
    private final ObjectMapper json;
    Ledger(Store s,ObjectMapper json) {this.s=s;this.json=json;}

    Map<String,Object> read(String airport,String shift,String snapshot) {
        if(snapshot!=null) {
            var row=s.need("SELECT payload FROM ledger_snapshot WHERE airport=? AND shift_id=? AND snapshot_id=?",airport,shift,snapshot);
            @SuppressWarnings("unchecked")
            Map<String,Object> payload=json.readValue(text(row,"payload"),Map.class);
            return payload;
        }
        var roles=s.db.queryForList("""
           SELECT sl.role_id AS roleId,COUNT(*) AS required,
           SUM(CASE WHEN a.slot_id IS NOT NULL AND a.review_reason IS NULL THEN 1 ELSE 0 END) AS assigned,
           SUM(CASE WHEN a.slot_id IS NULL OR a.review_reason IS NOT NULL THEN 1 ELSE 0 END) AS missing
           FROM task t JOIN slot sl ON sl.task_id=t.task_id LEFT JOIN assignment a ON a.slot_id=sl.slot_id
           WHERE t.airport=? AND t.shift_id=? AND t.status='ACTIVE' GROUP BY sl.role_id ORDER BY sl.role_id
           """,airport,shift);
        var summary=s.need("""
            SELECT COUNT(*) AS taskCount,COUNT(CASE WHEN status='CANCELLED' THEN 1 END) AS cancelled
            FROM task WHERE airport=? AND shift_id=?
            """,airport,shift);
        long required=0,assigned=0;
        for(var role:roles) {
            required+=((Number)role.get("required")).longValue();
            assigned+=((Number)role.get("assigned")).longValue();
        }
        return new LinkedHashMap<>(Map.of("shiftId",shift,"required",required,"assigned",assigned,"missing",required-assigned,
               "byRole",roles,"taskCount",summary.get("taskCount"),"cancelled",summary.get("cancelled")));
    }
    List<Map<String,Object>> seats(String airport,String shift) {
        return s.db.queryForList("""
            SELECT t.task_id AS taskId,t.status AS taskStatus,sl.slot_id AS slotId,sl.role_id AS roleId,
                   a.person_id AS personId,a.decision_id AS decisionId,a.review_reason AS reviewReason,
                   g.owner AS followupOwner,g.offered_to AS offeredTo,t.stand AS stand,
                   DATE_FORMAT(t.start_at,'%Y-%m-%dT%H:%i:%sZ') AS startAt,
                   DATE_FORMAT(t.end_at,'%Y-%m-%dT%H:%i:%sZ') AS endAt,
                   DATE_FORMAT(g.due_at,'%Y-%m-%dT%H:%i:%sZ') AS dueAt,g.reason AS followupReason
            FROM task t JOIN slot sl ON sl.task_id=t.task_id LEFT JOIN assignment a ON a.slot_id=sl.slot_id
            LEFT JOIN gap_followup g ON g.slot_id=sl.slot_id WHERE t.airport=? AND t.shift_id=? ORDER BY sl.slot_id
            """,airport,shift);
    }
    Map<String,Object> freeze(String airport,String actor,Map<String,Object> body) {
        String shift=required(body,"shiftId",32),reason=required(body,"reason",300),id=UUID.randomUUID().toString();
        var result=read(airport,shift,null);
        result.put("snapshotId",id);
        result.put("operatorId",actor);
        result.put("reason",reason);
        var now=s.need("SELECT UTC_TIMESTAMP(6) AS ts");
        result.put("recordedAt",time(now,"ts").atOffset(ZoneOffset.UTC).toString());
        result.put("seats",seats(airport,shift));
        s.db.update("INSERT INTO ledger_snapshot VALUES(?,?,?,?,?,?)",id,airport,shift,now.get("ts"),actor,json.writeValueAsString(result));
        s.log(airport,actor,"LEDGER_CLOSE",shift,"清点 "+id+" "+reason.substring(0,Math.min(250,reason.length())));
        return result;
    }
}
