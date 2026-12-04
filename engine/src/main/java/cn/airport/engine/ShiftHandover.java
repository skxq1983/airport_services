package cn.airport.engine;

import static cn.airport.engine.Values.*;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

@Component
class ShiftHandover {
    private final Store store;
    ShiftHandover(Store store){this.store=store;}

    record Entry(String slot,String task,String role,String flight,String stand,String arrive,
                 String owner,String due,String reason,String offeredBy,String offeredTo,
                 String person,String review,boolean overdue) {}
    record ListResult(String shift,long version,String asOf,boolean limited,List<Entry> items) {}

    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public ListResult register(String airport,String actor,String shift){
        store.operator(airport,actor);
        if(shift==null || shift.isBlank() || shift.length()>32)throw DomainError.invalid("需要明确的班次");
        var header=store.one("""
            SELECT COALESCE((SELECT schedule_version FROM schedule_guard WHERE airport=?),0) AS v,
                   DATE_FORMAT(UTC_TIMESTAMP(6),'%Y-%m-%dT%H:%i:%s.%fZ') AS atTime
            """,airport);
        var rows=store.db.query("""
            SELECT sl.slot_id,t.task_id,sl.role_id,f.flight_no,t.stand,
                   DATE_FORMAT(t.arrive_by,'%Y-%m-%dT%H:%i:%sZ'),g.owner,
                   DATE_FORMAT(g.due_at,'%Y-%m-%dT%H:%i:%sZ'),g.reason,g.offered_by,g.offered_to,
                   a.person_id,a.review_reason,(g.due_at<=UTC_TIMESTAMP())
            FROM task t JOIN flight_current f ON f.flight_id=t.flight_id AND f.airport=t.airport
            JOIN slot sl ON sl.task_id=t.task_id LEFT JOIN assignment a ON a.slot_id=sl.slot_id
            LEFT JOIN gap_followup g ON g.slot_id=sl.slot_id
            WHERE t.airport=? AND t.shift_id=? AND t.status='ACTIVE'
              AND (a.slot_id IS NULL OR a.review_reason IS NOT NULL)
            ORDER BY CASE WHEN g.offered_to=? THEN 0 WHEN g.owner=? THEN 1 ELSE 2 END,
                     CASE WHEN g.due_at<=UTC_TIMESTAMP() THEN 0 ELSE 1 END,
                     COALESCE(g.due_at,t.arrive_by),sl.slot_id LIMIT 501
            """,(rs,i)->new Entry(rs.getString(1),rs.getString(2),rs.getString(3),rs.getString(4),
                rs.getString(5),rs.getString(6),rs.getString(7),rs.getString(8),rs.getString(9),
                rs.getString(10),rs.getString(11),rs.getString(12),rs.getString(13),rs.getBoolean(14)),
                airport,shift,actor,actor);
        return new ListResult(shift,version(header,"v"),text(header,"atTime"),rows.size()>500,
            rows.subList(0,Math.min(500,rows.size())));
    }

    record Selected(String id,Map<String,Object> followup) {}
    Map<String,Object> apply(String airport,String actor,Map<String,Object> body){
        String shift=required(body,"shiftId",32),action=required(body,"action",12),reason=required(body,"reason",250);
        if(!List.of("OFFER","ACCEPT","WITHDRAW").contains(action))throw DomainError.invalid("交班动作无效");
        long current=version(store.need("SELECT schedule_version FROM schedule_guard WHERE airport=?",airport),"schedule_version");
        if(current!=version(body,"expectedVersion"))throw DomainError.conflict("班次资料已更新，请刷新后重新核实所选事项");
        if(!(body.get("slots") instanceof List<?> raw) || raw.isEmpty() || raw.size()>50) {
            throw DomainError.invalid("一次请选择 1 至 50 个跟办名额");
        }
        String recipient=null;
        if(action.equals("OFFER")){
            recipient=required(body,"toOperator",64);
            if(recipient.equals(actor))throw DomainError.invalid("移交人和接班人须不同");
            store.operator(airport,recipient);
        }
        var seen=new HashSet<String>();
        var selected=new ArrayList<Selected>();
        for(Object value:raw){
            if(!(value instanceof String id)||id.isBlank()||id.length()>128||!seen.add(id))
                throw DomainError.invalid("名额标识无效或重复");
            var task=store.target(airport,id);
            if(!shift.equals(text(task,"shift_id")) || !"ACTIVE".equals(text(task,"status"))
                ||task.get("person_id")!=null&&task.get("review_reason")==null) {
                throw DomainError.conflict("所选名额不再属于本班的待落实事项："+id);
            }
            var follow=store.one("SELECT * FROM gap_followup WHERE slot_id=? FOR UPDATE",id);
            if(follow==null)throw DomainError.conflict("名额尚未登记跟办责任人："+id);
            switch(action){
                case "OFFER" -> {
                    if(!actor.equals(follow.get("owner"))||follow.get("offered_to")!=null)
                        throw DomainError.conflict("仅能移交本人负责且未提出交接的事项："+id);
                }
                case "ACCEPT" -> {
                    if(!actor.equals(follow.get("offered_to"))||!Objects.equals(follow.get("owner"),follow.get("offered_by")))
                        throw DomainError.conflict("当前账号并非有效的指定接班人："+id);
                }
                case "WITHDRAW" -> {
                    if(!actor.equals(follow.get("owner"))||!actor.equals(follow.get("offered_by"))||follow.get("offered_to")==null)
                        throw DomainError.conflict("仅原移交人可撤回尚未接收的交接："+id);
                }
                default -> throw new IllegalStateException(action);
            }
            selected.add(new Selected(id,follow));
        }
        var results=new ArrayList<Map<String,Object>>();
        for(var entry:selected){
            String id=entry.id();
            switch(action){
                case "OFFER" -> store.db.update("UPDATE gap_followup SET offered_by=?,offered_to=? WHERE slot_id=?",actor,recipient,id);
                case "ACCEPT" -> store.db.update("UPDATE gap_followup SET owner=?,offered_by=NULL,offered_to=NULL WHERE slot_id=?",actor,id);
                case "WITHDRAW" -> store.db.update("UPDATE gap_followup SET offered_by=NULL,offered_to=NULL WHERE slot_id=?",id);
                default -> throw new IllegalStateException(action);
            }
            var row=new LinkedHashMap<String,Object>();
            row.put("slot",id);
            row.put("beforeOwner",entry.followup().get("owner"));
            row.put("owner",action.equals("ACCEPT")?actor:entry.followup().get("owner"));
            row.put("offeredTo",action.equals("OFFER")?recipient:null);
            results.add(row);
            store.log(airport,actor,"HANDOVER_"+action,id,reason);
        }
        return Map.of("action",action,"shift",shift,"version",current+1,"items",results);
    }
}
