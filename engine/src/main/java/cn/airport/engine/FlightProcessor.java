package cn.airport.engine;

import static cn.airport.engine.Values.*;
import java.time.LocalDateTime;
import java.util.*;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
class FlightProcessor {
    private final Store s;
    private final Eligibility eligibility;
    FlightProcessor(Store s,Eligibility eligibility) {this.s=s;this.eligibility=eligibility;}

    @Transactional
    public void quarantine(String kind,String detail) {s.issue(kind,detail);}

    @Transactional
    public void apply(String airport,String flight,String event,long revision) {
        var registered=s.one("SELECT event_id,airport,flight_id,revision FROM flight_event WHERE event_id=?",event);
        if(registered==null || !Objects.equals(registered.get("airport"),airport) || !Objects.equals(registered.get("flight_id"),flight)
                || version(registered,"revision")!=revision) {
            s.issue("ENVELOPE_MISMATCH","信封与登记事件不一致 "+event+" "+flight+" "+revision);
            return;
        }
        s.lockAirport(airport);
        s.need("SELECT flight_id FROM flight_current WHERE flight_id=? FOR SHARE",flight);
        s.db.update("INSERT INTO engine_cursor(flight_id,applied_revision) VALUES(?,0) ON DUPLICATE KEY UPDATE flight_id=flight_id",flight);
        long applied=version(s.need("SELECT applied_revision FROM engine_cursor WHERE flight_id=? FOR UPDATE",flight),"applied_revision");
        if(revision<=applied) return;
        var rows=s.db.queryForList("""
            SELECT * FROM flight_event WHERE flight_id=? AND revision>? AND revision<=? ORDER BY revision
            """,flight,applied,revision);
        for(var row: rows) {
            if(version(row,"revision")!=applied+1) break;
            applyRevision(row);
            applied++;
            var eid=text(row,"event_id");
            s.db.update("INSERT INTO engine_inbox VALUES(?,?,?,UTC_TIMESTAMP(6))",eid,flight,applied);
            s.db.update("UPDATE engine_cursor SET applied_revision=?,last_event_id=? WHERE flight_id=?",applied,eid,flight);
        }
        if(applied<revision) {
            s.db.update("""
              INSERT INTO engine_pending(event_id,airport,flight_id,revision,next_try) VALUES(?,?,?,?,UTC_TIMESTAMP()+INTERVAL 5 SECOND)
              ON DUPLICATE KEY UPDATE next_try=UTC_TIMESTAMP()+INTERVAL 5 SECOND
              """,event,airport,flight,revision);
        } else {
            s.db.update("DELETE FROM engine_pending WHERE flight_id=? AND revision<=?",flight,applied);
        }
        s.changed(airport);
    }

    private void applyRevision(Map<String,Object> row) {
        String flight=text(row,"flight_id"), airport=text(row,"airport");
        long revision=version(row,"revision");
        var existing=s.db.queryForList("""
            SELECT t.* FROM task t JOIN task_flight l ON l.task_id=t.task_id WHERE l.flight_id=? ORDER BY t.task_id
            """,flight);
        if("CANCELLED".equals(text(row,"status"))) {
            for(var task: existing) {
                var id=text(task,"task_id");
                s.db.update("UPDATE task_flight SET active=FALSE,applied_revision=? WHERE task_id=? AND flight_id=?",revision,id,flight);
                var alternative=s.one("""
                    SELECT e.* FROM task_flight l JOIN flight_event e ON e.flight_id=l.flight_id AND e.revision=l.applied_revision
                    WHERE l.task_id=? AND l.active=TRUE ORDER BY l.flight_id LIMIT 1
                    """,id);
                if(alternative!=null) {
                    if(Objects.equals(flight,task.get("flight_id"))) transferAnchor(task,alternative);
                    continue;
                }
                for(var a:s.db.queryForList("SELECT a.* FROM assignment a JOIN slot s ON a.slot_id=s.slot_id WHERE s.task_id=?",id)) {
                    String slot=text(a,"slot_id");
                    s.history(slot,text(a,"person_id"),null,"flight-event","CANCEL","航班撤销 "+text(row,"event_id"),UUID.randomUUID().toString());
                    s.db.update("DELETE FROM assignment WHERE slot_id=?",slot);
                    s.db.update("UPDATE slot SET slot_version=slot_version+1 WHERE slot_id=?",slot);
                }
                s.db.update("DELETE g FROM gap_followup g JOIN slot s ON s.slot_id=g.slot_id WHERE s.task_id=?",id);
                s.db.update("UPDATE task SET status='CANCELLED',flight_revision=?,task_version=task_version+1 WHERE task_id=?",revision,id);
            }
            return;
        }
        LocalDateTime anchor=time(row,row.get("estimated_at")==null?"scheduled_at":"estimated_at");
        // Retain the initial rule version on amendments, so that a later release cannot silently alter existing seats.
        var rules=s.db.queryForList("""
          SELECT r.* FROM task_rule r LEFT JOIN task t ON t.flight_id=? AND t.template_id=r.template_id
          WHERE r.airport=? AND r.direction=? AND (
             (t.task_id IS NOT NULL AND r.version_no=t.rule_version) OR
             (t.task_id IS NULL AND ? >=r.valid_from AND ? <r.valid_until AND r.published_at<=?))
          ORDER BY r.template_id,r.version_no DESC,r.role_id
          """,flight,airport,text(row,"direction"),anchor,anchor,time(row,"updated_at"));
        if(rules.isEmpty()) {s.issue("RULE_MISSING","未匹配规则 "+airport+" "+flight+" "+revision);return;}
        var selected=new HashMap<String,Long>();
        for(var r:rules) {
            String template=text(r,"template_id");
            long rv=version(r,"version_no");
            Long chosen=selected.putIfAbsent(template,rv);
            if(chosen!=null && chosen!=rv) continue;
            var shared=s.one("SELECT * FROM shared_work WHERE airport=? AND flight_id=? AND template_id=?",airport,flight,template);
            String id=(shared==null?flight:"@"+text(shared,"instance_id"))+":"+template;
            LocalDateTime start=anchor.plusMinutes(version(r,"start_offset")), end=start.plusMinutes(version(r,"duration_min"));
            LocalDateTime deadline=start.plusMinutes(version(r,"arrive_offset"));
            if(chosen==null) {
                var old=s.one("SELECT * FROM task WHERE task_id=?",id);
                if(old!=null && shared!=null && "ACTIVE".equals(old.get("status")) &&
                    !flight.equals(shared.get("anchor_flight")) && !flight.equals(old.get("flight_id"))) {
                    link(id,flight,revision);
                    continue;
                }
                if(old==null) {
                    s.db.update("""
                      INSERT INTO task(task_id,flight_id,airport,template_id,task_version,rule_version,stand,start_at,end_at,arrive_by,status,flight_revision,shift_id,predecessor)
                      VALUES(?,?,?,?,1,?,?,?,?,?,'ACTIVE',?,?,?)
                      """,id,flight,airport,template,rv,row.get("stand"),start,end,deadline,revision,text(row,"operation_date"),r.get("predecessor"));
                } else {
                    boolean material=!Objects.equals(row.get("stand"),old.get("stand")) || !start.equals(time(old,"start_at"))
                           || !end.equals(time(old,"end_at")) || !deadline.equals(time(old,"arrive_by"));
                    s.db.update("""
                      UPDATE task SET flight_id=?,flight_revision=?,task_version=task_version+1,stand=?,start_at=?,end_at=?,arrive_by=?,status='ACTIVE',shift_id=? WHERE task_id=?
                      """,flight,revision,row.get("stand"),start,end,deadline,text(row,"operation_date"),id);
                    if(material) {
                        s.db.update("""
                          UPDATE assignment a JOIN slot s ON s.slot_id=a.slot_id
                          SET a.review_reason='航班时刻或机位变更，须调度员重新核对' WHERE s.task_id=?
                          """,id);
                        s.log(airport,"flight-event","FLIGHT_CHANGED",id,"原机位 "+old.get("stand")+" 原时刻 "+old.get("start_at")+"；新机位 "+row.get("stand")+" 新时刻 "+start);
                    }
                }
                link(id,flight,revision);
            }
            for(int n=1;n<=version(r,"capacity");n++) {
                String role=text(r,"role_id"),slot=id+":"+role+":"+n;
                s.db.update("INSERT INTO slot VALUES(?,?,?,?,1) ON DUPLICATE KEY UPDATE slot_id=slot_id",slot,id,role,n);
            }
        }
        var current=s.need("SELECT revision FROM flight_current WHERE flight_id=?",flight);
        if(version(current,"revision")==revision) recheck(airport,flight);
    }

    private void link(String id,String flight,long revision) {
        s.db.update("""
            INSERT INTO task_flight VALUES(?,?,?,TRUE) ON DUPLICATE KEY UPDATE applied_revision=VALUES(applied_revision),active=TRUE
            """,id,flight,revision);
    }

    private void transferAnchor(Map<String,Object> task,Map<String,Object> event) {
        String airport=text(task,"airport"),id=text(task,"task_id"),flight=text(event,"flight_id");
        var rule=s.need("""
            SELECT start_offset,duration_min,arrive_offset FROM task_rule WHERE airport=? AND template_id=? AND version_no=?
            AND direction=? ORDER BY role_id LIMIT 1
            """,airport,task.get("template_id"),task.get("rule_version"),event.get("direction"));
        var start=time(event,event.get("estimated_at")==null?"scheduled_at":"estimated_at").plusMinutes(version(rule,"start_offset"));
        s.db.update("""
            UPDATE task SET flight_id=?,flight_revision=?,task_version=task_version+1,stand=?,start_at=?,end_at=?,arrive_by=?,shift_id=?
            WHERE task_id=?
            """,flight,event.get("revision"),event.get("stand"),start,start.plusMinutes(version(rule,"duration_min")),
                 start.plusMinutes(version(rule,"arrive_offset")),text(event,"operation_date"),id);
        s.db.update("UPDATE assignment a JOIN slot sl ON sl.slot_id=a.slot_id SET a.review_reason='共用任务主航段撤销，核对剩余航段' WHERE sl.task_id=?",id);
        recheck(airport,flight);
    }

    private void recheck(String airport,String flight) {
        for(var a:s.db.queryForList("""
             SELECT a.* FROM assignment a JOIN slot sl ON sl.slot_id=a.slot_id JOIN task t ON t.task_id=sl.task_id
             WHERE t.flight_id=? AND a.review_reason IS NOT NULL ORDER BY a.slot_id
             """,flight)) {
            String slot=text(a,"slot_id"),person=text(a,"person_id");
            var verdict=eligibility.check(s.target(airport,slot),person);
            if(verdict.eligible()) {
                s.db.update("UPDATE assignment SET review_reason=NULL WHERE slot_id=?",slot);
            } else if(!verdict.reason().contains("先复核") && !verdict.reason().contains("正在重算")) {
                s.history(slot,person,null,"flight-event","RELEASE",verdict.reason(),UUID.randomUUID().toString());
                s.db.update("DELETE FROM assignment WHERE slot_id=?",slot);
                s.db.update("UPDATE slot SET slot_version=slot_version+1 WHERE slot_id=?",slot);
            }
        }
    }
}
