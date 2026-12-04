package cn.airport.web;

import jakarta.servlet.http.HttpServletRequest;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

@RestController
@RequestMapping("/api/v1/flight-trace")
class FlightTrace {
    record Revision(long revision,long sourceVersion,String message,String event,
                    String flight,String direction,String day,String stand,String state,
                    LocalDateTime scheduled,LocalDateTime estimated,LocalDateTime received,
                    String delivery,Integer attempts,LocalDateTime published,LocalDateTime consumed) {}
    record Delta(String label,String before,String after) {}
    record Step(Revision item,List<Delta> changes) {}
    record TaskRef(String id,String template,String state,long applied,boolean linked,
                   String shift,int required,int assigned) {}
    record Trace(String flightId,long latest,long applied,long anchor,List<Step> steps,
                 Long before,List<TaskRef> tasks,boolean tasksLimited) {}

    private final NamedParameterJdbcTemplate db;
    FlightTrace(NamedParameterJdbcTemplate db){this.db=db;}

    @GetMapping("/{id}")
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ,timeout=8)
    public Trace read(HttpServletRequest request,@PathVariable String id,@RequestParam(required=false) Long before,
                      @RequestParam(required=false) Long anchor) {
        var user=Access.user(request);
        if(!user.canDispatch() || !user.shift().isEmpty() || !user.role().isEmpty()) Access.forbid();
        if(id.isBlank() || id.length()>64 || before!=null && before<=1 || anchor!=null && anchor<1) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"航段或修订范围无效");
        }
        var args=new MapSqlParameterSource("airport",user.airport()).addValue("id",id);
        var current=db.query("""
            SELECT f.revision,COALESCE(c.applied_revision,0)
            FROM flight_current f LEFT JOIN engine_cursor c ON c.flight_id=f.flight_id
            WHERE f.airport=:airport AND f.flight_id=:id
            """,args,(rs,i)->new long[]{rs.getLong(1),rs.getLong(2)});
        if(current.isEmpty())throw new ResponseStatusException(HttpStatus.NOT_FOUND,"当前范围内没有此航段");
        long latest=current.getFirst()[0];
        long bound=anchor==null?latest:anchor;
        if(bound>latest || before!=null && before>bound) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"修订范围超过当前航段");
        }
        args.addValue("upper",before==null?bound:before-1);
        var history=db.query("""
            SELECT e.revision,e.source_version,e.message_id,e.event_id,e.flight_no,e.direction,
                   e.operation_date,e.stand,e.status,e.scheduled_at,e.estimated_at,e.updated_at,
                   o.state,o.attempts,o.published_at,i.applied_at
            FROM flight_event e
            LEFT JOIN outbox o ON o.event_id=e.event_id AND o.airport=e.airport
            LEFT JOIN engine_inbox i ON i.event_id=e.event_id AND i.flight_id=e.flight_id AND i.revision=e.revision
            WHERE e.airport=:airport AND e.flight_id=:id AND e.revision<=:upper
            ORDER BY e.revision DESC LIMIT 21
            """,args,(rs,index)->new Revision(rs.getLong(1),rs.getLong(2),rs.getString(3),rs.getString(4),
                rs.getString(5),rs.getString(6),rs.getString(7),rs.getString(8),rs.getString(9),
                rs.getObject(10,LocalDateTime.class),rs.getObject(11,LocalDateTime.class),
                rs.getObject(12,LocalDateTime.class),rs.getString(13),rs.getObject(14,Integer.class),
                rs.getObject(15,LocalDateTime.class),rs.getObject(16,LocalDateTime.class)));
        var steps=new ArrayList<Step>();
        for(int index=0;index<Math.min(history.size(),20);index++) {
            var row=history.get(index);
            var previous=index+1<history.size()?history.get(index+1):null;
            steps.add(new Step(row,change(previous,row)));
        }
        var tasks=db.query("""
            SELECT t.task_id,t.template_id,t.status,l.applied_revision,l.active,t.shift_id,
                   COUNT(s.slot_id),SUM(CASE WHEN a.slot_id IS NOT NULL AND a.review_reason IS NULL THEN 1 ELSE 0 END)
            FROM task_flight l JOIN task t ON t.task_id=l.task_id
            LEFT JOIN slot s ON s.task_id=t.task_id LEFT JOIN assignment a ON a.slot_id=s.slot_id
            WHERE t.airport=:airport AND l.flight_id=:id
            GROUP BY t.task_id,t.template_id,t.status,l.applied_revision,l.active,t.shift_id
            ORDER BY t.task_id LIMIT 101
            """,args,(rs,i)->new TaskRef(rs.getString(1),rs.getString(2),rs.getString(3),rs.getLong(4),
                rs.getBoolean(5),rs.getString(6),rs.getInt(7),rs.getInt(8)));
        Long next=history.size()>20?steps.getLast().item().revision():null;
        return new Trace(id,latest,current.getFirst()[1],bound,steps,next,tasks.subList(0,Math.min(tasks.size(),100)),tasks.size()>100);
    }

    private static List<Delta> change(Revision previous,Revision row) {
        var after=fields(row);
        var before=previous==null?new LinkedHashMap<String,String>():fields(previous);
        var changes=new ArrayList<Delta>();
        after.forEach((label,value)->{
            if(!java.util.Objects.equals(before.get(label),value)) {
                changes.add(new Delta(label,before.get(label),value));
            }
        });
        return changes;
    }

    private static LinkedHashMap<String,String> fields(Revision row) {
        var result=new LinkedHashMap<String,String>();
        result.put("航班号",row.flight());
        result.put("方向",row.direction());
        result.put("运行日",row.day());
        result.put("机位",row.stand());
        result.put("航班状态",row.state());
        result.put("计划时刻",row.scheduled()==null?null:row.scheduled().toString());
        result.put("预计时刻",row.estimated()==null?null:row.estimated().toString());
        return result;
    }
}
