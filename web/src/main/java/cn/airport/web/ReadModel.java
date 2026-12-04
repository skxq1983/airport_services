package cn.airport.web;

import org.springframework.jdbc.core.namedparam.*;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.*;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;
import java.util.*;

@Service
@Transactional(readOnly=true, isolation=Isolation.REPEATABLE_READ)
class ReadModel {
    final NamedParameterJdbcTemplate db;
    private final CursorCodec cursors;
    ReadModel(NamedParameterJdbcTemplate db,CursorCodec cursors){this.db=db;this.cursors=cursors;}

    static final String TASK_SCOPE="""
        t.airport=:airport AND (:shift='' OR t.shift_id=:shift)
        AND (:role='' OR EXISTS(SELECT 1 FROM slot sr WHERE sr.task_id=t.task_id AND sr.role_id=:role))
        """;
    static MapSqlParameterSource scope(Access.User u){
        return new MapSqlParameterSource().addValue("airport",u.airport()).addValue("shift",u.shift()).addValue("role",u.role());
    }
    static String s(Map<String,String> f,String k){
        String value=f.getOrDefault(k,"").trim();
        if(value.length()>128)throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"筛选内容过长");
        return value;
    }
    static String stamp(String field){return "DATE_FORMAT("+field+",'%Y-%m-%dT%H:%i:%sZ')";}
    private String version(MapSqlParameterSource p) {
        return db.queryForObject("""
            SELECT CONCAT((SELECT COALESCE(SUM(revision),0) FROM flight_current WHERE airport=:airport),'-',
              (SELECT COALESCE(MAX(schedule_version),0) FROM schedule_guard WHERE airport=:airport))
            """,p,String.class);
    }
    private Map<String,Object> page(String sql,String kind,Access.User u,Map<String,String> filters,MapSqlParameterSource p){
        int limit;
        try{limit=Integer.parseInt(filters.getOrDefault("limit","50"));}
        catch(NumberFormatException e){throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"页大小须为整数");}
        if(limit<1||limit>200)throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"页大小须在 1 至 200 之间");
        TreeMap<String,String> selected=new TreeMap<>(filters);selected.remove("cursor");
        String scope=kind+"|"+u+"|"+selected;
        String version=version(p);
        if(kind.equals("review")){
            String changes=db.queryForObject("""
                SELECT CONCAT(COUNT(*),'-',COALESCE(SUM(CRC32(CONCAT(issue_id,':',disposition))),0))
                FROM acdm_review WHERE airport=:airport
                """,p,String.class);
            version=version+"-"+changes;
        }
        var position=cursors.decode(filters.get("cursor"),scope,version);
        p.addValue("bound",limit+1).addValue("offset",position.offset()).addValue("asOf",position.atMillis());
        List<Map<String,Object>> rows=db.queryForList(sql+" LIMIT :bound OFFSET :offset",p);
        boolean more=rows.size()>limit;
        Map<String,Object> result=new LinkedHashMap<>();
        result.put("items",more?rows.subList(0,limit):rows);
        result.put("nextCursor",more?cursors.encode(position.offset()+limit,position.atMillis(),scope,version):null);
        return result;
    }
    List<Map<String,Object>> snapshots(Access.User user,String shiftId) {
        var args=new org.springframework.jdbc.core.namedparam.MapSqlParameterSource("airport",user.airport())
            .addValue("shift",shiftId);
        return db.queryForList("""
            SELECT snapshot_id AS id,operator_id AS operator,DATE_FORMAT(recorded_at,'%Y-%m-%dT%H:%i:%sZ') AS recorded
            FROM ledger_snapshot WHERE airport=:airport AND shift_id=:shift ORDER BY recorded_at DESC,snapshot_id LIMIT 100
            """,args);
    }
    Map<String,Object> flights(Access.User u,Map<String,String> filters){
        var p=scope(u).addValue("day",s(filters,"operationDate")).addValue("direction",s(filters,"direction"))
            .addValue("flightId",s(filters,"flightId"));
        String sql="""
           SELECT f.flight_id flightId,f.flight_no flightNo,f.direction,CAST(f.operation_date AS CHAR) operationDate,
                  f.stand,f.status,f.revision,COALESCE(c.applied_revision,0) appliedRevision,
                  DATE_FORMAT(f.scheduled_at,'%Y-%m-%dT%H:%i:%sZ') scheduledAt,
                  DATE_FORMAT(f.estimated_at,'%Y-%m-%dT%H:%i:%sZ') estimatedAt,
                  DATE_FORMAT(f.updated_at,'%Y-%m-%dT%H:%i:%sZ') updatedAt
           FROM flight_current f LEFT JOIN engine_cursor c ON f.flight_id=c.flight_id
           WHERE f.airport=:airport AND (:day='' OR CAST(f.operation_date AS CHAR)=:day)
           AND (:flightId='' OR f.flight_id=:flightId) AND (:direction='' OR f.direction=:direction)
           AND ((:shift='' AND :role='') OR EXISTS(SELECT 1 FROM task t JOIN task_flight tf ON tf.task_id=t.task_id WHERE tf.flight_id=f.flight_id AND
           """+TASK_SCOPE+")) ORDER BY f.scheduled_at,f.flight_id";
        return page(sql,"flights",u,filters,p);
    }
    Map<String,Object> intakeReview(Access.User u,Map<String,String> filters){
        var p=scope(u).addValue("flightId",s(filters,"flightId"));
        String sql="""
            SELECT r.issue_id issueId,r.flight_id flightId,f.flight_no flightNo,
              r.source_version sourceVersion,f.source_version currentSourceVersion,r.disposition,r.reason,
              DATE_FORMAT(r.received_at,'%Y-%m-%dT%H:%i:%sZ') receivedAt,
              CASE WHEN r.disposition='CONFLICT'
                THEN '核对航段、源版本和变更内容，请来源方明确正确报文及版本'
                ELSE '核对源报文序号与缺失的前序版本，等待按序补发' END verifyFields
            FROM acdm_review r JOIN flight_current f ON f.flight_id=r.flight_id AND r.airport=f.airport
            WHERE f.airport=:airport AND r.disposition IN ('CONFLICT','WAITING')
              AND (:flightId='' OR f.flight_id=:flightId)
              AND ((:shift='' AND :role='') OR EXISTS(SELECT 1 FROM task t JOIN task_flight tf
                  ON tf.task_id=t.task_id WHERE tf.flight_id=f.flight_id AND
            """+TASK_SCOPE+")) ORDER BY r.received_at DESC,r.issue_id DESC";
        return page(sql,"review",u,filters,p);
    }
    private static final String TASK_SELECT="""
        SELECT t.task_id taskId,t.flight_id flightId,f.flight_no flightNo,t.template_id templateId,t.task_version taskVersion,
               t.stand,t.status,t.flight_revision flightRevision,f.revision currentRevision,t.shift_id shiftId,
               t.predecessor,t.rule_version ruleVersion,
               DATE_FORMAT(t.start_at,'%Y-%m-%dT%H:%i:%sZ') startAt,DATE_FORMAT(t.end_at,'%Y-%m-%dT%H:%i:%sZ') endAt,
               DATE_FORMAT(t.arrive_by,'%Y-%m-%dT%H:%i:%sZ') arriveBy,
               CASE WHEN t.status='CANCELLED' THEN 0 ELSE COUNT(s.slot_id) END required,
               COUNT(CASE WHEN a.review_reason IS NULL THEN a.slot_id END) assigned,
               CASE WHEN t.status='CANCELLED' THEN 0 ELSE COUNT(s.slot_id)-COUNT(CASE WHEN a.review_reason IS NULL THEN a.slot_id END) END missing
        FROM task t JOIN flight_current f ON t.flight_id=f.flight_id
        LEFT JOIN slot s ON s.task_id=t.task_id AND (:role='' OR s.role_id=:role)
        LEFT JOIN assignment a ON a.slot_id=s.slot_id
        WHERE
        """;
    Map<String,Object> tasks(Access.User u,Map<String,String> filters){
        var p=scope(u).addValue("filterShift",s(filters,"shiftId")).addValue("stand",s(filters,"stand"))
            .addValue("filterRole",s(filters,"role")).addValue("flightId",s(filters,"flightId"))
            .addValue("dueOnly","true".equals(s(filters,"dueOnly"))).addValue("owner",s(filters,"owner"));
        String sql=TASK_SELECT+TASK_SCOPE+"""
            AND (:filterShift='' OR t.shift_id=:filterShift) AND (:stand='' OR t.stand=:stand)
            AND (:flightId='' OR EXISTS(SELECT 1 FROM task_flight link WHERE link.task_id=t.task_id AND link.flight_id=:flightId))
            AND (:filterRole='' OR s.role_id=:filterRole)
            AND ((:dueOnly=FALSE AND :owner='') OR EXISTS(SELECT 1 FROM slot watch
                JOIN gap_followup follow ON watch.slot_id=follow.slot_id WHERE watch.task_id=t.task_id
                  AND (:role='' OR watch.role_id=:role) AND (:filterRole='' OR watch.role_id=:filterRole)
                  AND (:dueOnly=FALSE OR follow.due_at<=FROM_UNIXTIME(:asOf/1000)) AND (:owner='' OR follow.owner=:owner)))
            GROUP BY t.task_id,f.flight_id
            """+("true".equals(s(filters,"missing"))?" HAVING missing>0 ":"")+" ORDER BY t.start_at,t.task_id";
        return page(sql,"tasks",u,filters,p);
    }
    void requireSlot(Access.User u,String slotId,String taskId){
        var p=scope(u).addValue("slot",slotId).addValue("task",taskId==null?"":taskId);
        Long n=db.queryForObject("SELECT COUNT(*) FROM slot s JOIN task t ON t.task_id=s.task_id WHERE "+TASK_SCOPE+
            " AND (:role='' OR s.role_id=:role) AND s.slot_id=:slot AND (:task='' OR t.task_id=:task)",p,Long.class);
        if(n==null || n!=1)throw new ResponseStatusException(HttpStatus.NOT_FOUND,"找不到此班次的名额");
    }
    Map<String,Object> detail(Access.User u,String taskId){
        var p=scope(u).addValue("task",taskId);
        var rows=db.queryForList(TASK_SELECT+TASK_SCOPE+" AND t.task_id=:task GROUP BY t.task_id,f.flight_id",p);
        if(rows.isEmpty())throw new ResponseStatusException(HttpStatus.NOT_FOUND,"找不到此班次的任务");
        var result=new LinkedHashMap<>(rows.getFirst());
        result.put("slots",db.queryForList("""
          SELECT s.slot_id slotId,s.role_id roleId,s.slot_no slotNo,s.slot_version slotVersion,
            a.person_id personId,g.person_name personName,a.operator_id operatorId,a.decision_id decisionId,
            DATE_FORMAT(a.confirmed_at,'%Y-%m-%dT%H:%i:%sZ') confirmedAt,a.review_reason reviewReason,
            h.owner,h.reason followupReason,h.offered_to offeredTo,h.offered_by offeredBy,
            DATE_FORMAT(h.due_at,'%Y-%m-%dT%H:%i:%sZ') dueAt
          FROM slot s LEFT JOIN assignment a ON a.slot_id=s.slot_id LEFT JOIN person_guard g ON a.person_id=g.person_id
          LEFT JOIN gap_followup h ON s.slot_id=h.slot_id
          WHERE s.task_id=:task AND (:role='' OR s.role_id=:role) ORDER BY s.role_id,s.slot_no
          """,p));
        return result;
    }
    Map<String,Object> history(Access.User u,Map<String,String> f){
        var p=scope(u).addValue("task",s(f,"taskId")).addValue("filterShift",s(f,"shiftId"));
        return page("""
          SELECT h.decision_id decisionId,h.slot_id slotId,t.task_id taskId,t.shift_id shiftId,f.flight_no flightNo,s.role_id roleId,
            h.old_person_id oldPersonId,h.person_id personId,p.person_name personName,h.operator_id operatorId,
            DATE_FORMAT(h.decided_at,'%Y-%m-%dT%H:%i:%sZ') decidedAt,h.reason,h.action
          FROM decision_history h JOIN slot s ON h.slot_id=s.slot_id JOIN task t ON s.task_id=t.task_id
          JOIN flight_current f ON f.flight_id=t.flight_id LEFT JOIN person_guard p ON p.person_id=h.person_id WHERE
          """+TASK_SCOPE+" AND (:role='' OR s.role_id=:role) AND (:task='' OR t.task_id=:task) AND (:filterShift='' OR t.shift_id=:filterShift) ORDER BY h.decided_at DESC,h.decision_id DESC","history",u,f,p);
    }
    Map<String,Object> ledger(Access.User u,String shift){
        if(shift==null || shift.isBlank())throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"请指定班次");
        if(!u.shift().isBlank()&&!u.shift().equals(shift))Access.forbid();
        var p=scope(u).addValue("target",shift);
        var roles=db.queryForList("""
            SELECT s.role_id roleId,COUNT(*) required,COUNT(CASE WHEN a.review_reason IS NULL THEN a.slot_id END) assigned,
              COUNT(*)-COUNT(CASE WHEN a.review_reason IS NULL THEN a.slot_id END) missing
            FROM slot s JOIN task t ON t.task_id=s.task_id LEFT JOIN assignment a ON s.slot_id=a.slot_id WHERE
            """+TASK_SCOPE+" AND t.status='ACTIVE' AND t.shift_id=:target AND (:role='' OR s.role_id=:role) GROUP BY s.role_id ORDER BY s.role_id",p);
        Map<String,Object> r=new LinkedHashMap<>();r.put("shiftId",shift);r.put("byRole",roles);
        r.putAll(db.queryForMap("SELECT COUNT(*) taskCount,COUNT(CASE WHEN t.status='CANCELLED' THEN 1 END) cancelled FROM task t WHERE "+TASK_SCOPE+" AND t.shift_id=:target",p));
        for(var k:List.of("assigned","required","missing"))r.put(k,roles.stream().mapToLong(row->((Number)row.get(k)).longValue()).sum());
        return r;
    }
}
