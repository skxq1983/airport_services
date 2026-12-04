package cn.airport.engine;

import static cn.airport.engine.Values.*;
import java.time.*;
import java.util.*;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.ObjectMapper;

@Service
class CommandService {
    private final Store s;
    private final Eligibility eligibility;
    private final ObjectMapper json;
    private final Ledger ledger;
    private final ShiftHandover handovers;
    CommandService(Store s,Eligibility eligibility,ObjectMapper json,Ledger ledger,ShiftHandover handovers) {this.s=s;this.eligibility=eligibility;this.json=json;this.ledger=ledger;this.handovers=handovers;}

    @Transactional
    public Map<String,Object> run(String action,String airport,String operator,String key,Map<String,Object> args) {
        s.operator(airport,operator);
        if(key==null||key.isBlank()||key.length()>100) throw DomainError.invalid("需要长度不超过100的幂等键");
        s.lockAirport(airport);
        String digest=sha(action+"\n"+json.writeValueAsString(new TreeMap<>(args)));
        var prior=s.one("SELECT * FROM command_receipt WHERE airport=? AND operator_id=? AND request_id=?",airport,operator,key);
        if(prior!=null) {
            if(!Objects.equals(digest,prior.get("digest"))) throw DomainError.conflict("幂等键已用于不同指令");
            @SuppressWarnings("unchecked")
            Map<String,Object> receipt=json.readValue(text(prior,"response_json"),Map.class);
            return receipt;
        }
        Map<String,Object> result=switch(action) {
            case "assignments/confirm" -> confirm(airport,operator,args);
            case "gaps/followup" -> followup(airport,operator,args);
            case "handover/offer" -> handover(airport,operator,args,false);
            case "handover/accept" -> handover(airport,operator,args,true);
            case "availability" -> availability(airport,operator,args);
            case "handover/batch" -> handovers.apply(airport,operator,args);
            case "ledger/close" -> ledger.freeze(airport,operator,args);
            default -> throw DomainError.missing();
        };
        s.db.update("INSERT INTO command_receipt VALUES(?,?,?,?,?,UTC_TIMESTAMP(6))",airport,operator,key,digest,json.writeValueAsString(result));
        s.changed(airport);
        return result;
    }

    private Map<String,Object> confirm(String airport,String actor,Map<String,Object> args) {
        String slot=required(args,"slotId",128),person=required(args,"personId",64),task=required(args,"taskId",96);
        var t=s.target(airport,slot);
        if(!Objects.equals(task,t.get("task_id"))) throw DomainError.invalid("名额不属于指定任务");
        var grant=s.need("SELECT valid_from,valid_until FROM engine_operator WHERE airport=? AND operator_id=?",airport,actor);
        if(time(t,"start_at").isBefore(time(grant,"valid_from")) || time(t,"end_at").isAfter(time(grant,"valid_until")))
            throw new DomainError(403,"任务超出调度授权时段");
        if(version(args,"expectedTaskVersion")!=version(t,"task_version") || version(args,"expectedSlotVersion")!=version(t,"slot_version"))
            throw DomainError.conflict("任务或名额版本已改变，请刷新");
        eligibility.lockSources(t,person);
        var v=eligibility.check(t,person);
        if(!v.eligible()) throw DomainError.invalid(v.reason());
        String old=text(t,"person_id");
        boolean replace=old!=null && !old.equals(person);
        String reason=replace?required(args,"reason",300):Objects.toString(args.get("reason"),"调度员确认");
        if(reason.length()>300) throw DomainError.invalid("原因过长");
        if(old!=null && !replace && t.get("review_reason")==null) throw DomainError.conflict("该人员已在本名额生效");
        String id=UUID.randomUUID().toString();
        s.history(slot,old,person,actor,replace?"REASSIGN":"CONFIRM",reason,id);
        s.db.update("""
            INSERT INTO assignment(slot_id,person_id,operator_id,confirmed_at,decision_id,review_reason)
            VALUES(?,?,?,UTC_TIMESTAMP(6),?,NULL) ON DUPLICATE KEY UPDATE
            person_id=VALUES(person_id),operator_id=VALUES(operator_id),confirmed_at=VALUES(confirmed_at),decision_id=VALUES(decision_id),review_reason=NULL
            """,slot,person,actor,id);
        s.db.update("UPDATE slot SET slot_version=slot_version+1 WHERE slot_id=?",slot);
        s.db.update("DELETE FROM gap_followup WHERE slot_id=?",slot);
        var confirmed=s.need("SELECT confirmed_at FROM assignment WHERE slot_id=?",slot);
        return Map.of("decisionId",id,"slotId",slot,"personId",person,"operatorId",actor,"taskVersion",version(t,"task_version"),
            "slotVersion",version(t,"slot_version")+1,"confirmedAt",time(confirmed,"confirmed_at").atOffset(ZoneOffset.UTC).toString(),"status","CONFIRMED");
    }

    private void requireGap(String airport,String slot) {
        var t=s.target(airport,slot);
        if(!"ACTIVE".equals(t.get("status")) || (t.get("person_id")!=null && t.get("review_reason")==null))
            throw DomainError.conflict("名额已落实或作业已撤销");
    }
    private Map<String,Object> followup(String airport,String actor,Map<String,Object> args) {
        String slot=required(args,"slotId",128),owner=required(args,"owner",64),reason=required(args,"reason",300);
        requireGap(airport,slot);
        s.operator(airport,owner);
        LocalDateTime due=time(args,"dueAt");
        var old=s.one("SELECT * FROM gap_followup WHERE slot_id=?",slot);
        if(old!=null && (!Objects.equals(actor,old.get("owner")) || !Objects.equals(owner,old.get("owner"))))
            throw DomainError.conflict("转移已有跟办责任须经双方交接");
        s.db.update("""
            INSERT INTO gap_followup(slot_id,owner,due_at,reason) VALUES(?,?,?,?)
            ON DUPLICATE KEY UPDATE due_at=VALUES(due_at),reason=VALUES(reason)
            """,slot,owner,due,reason);
        s.log(airport,actor,"FOLLOWUP",slot,reason);
        return Map.of("slotId",slot,"owner",owner,"dueAt",due.toString(),"status","OPEN");
    }

    private Map<String,Object> handover(String airport,String actor,Map<String,Object> args,boolean accept) {
        String slot=required(args,"slotId",128),reason=required(args,"reason",300);
        requireGap(airport,slot);
        var gap=s.need("SELECT * FROM gap_followup WHERE slot_id=?",slot);
        String owner=text(gap,"owner");
        if(accept) {
            if(!actor.equals(gap.get("offered_to")) || actor.equals(owner)) throw new DomainError(403,"仅受让方可确认接手");
            s.db.update("UPDATE gap_followup SET owner=?,offered_to=NULL,offered_by=NULL WHERE slot_id=?",actor,slot);
            s.log(airport,actor,"HANDOVER_ACCEPT",slot,"原责任人 "+owner+"；"+reason);
            return Map.of("slotId",slot,"owner",actor,"status","ACCEPTED");
        }
        String to=required(args,"toOperator",64);
        if(!actor.equals(owner)) throw new DomainError(403,"仅当前责任人可移交");
        s.operator(airport,to);
        if(to.equals(owner)) throw DomainError.invalid("接班人与交班人相同");
        if(gap.get("offered_to")!=null&&!to.equals(gap.get("offered_to"))) throw DomainError.conflict("已有未决移交");
        s.db.update("UPDATE gap_followup SET offered_to=?,offered_by=? WHERE slot_id=?",to,actor,slot);
        s.log(airport,actor,"HANDOVER_OFFER",slot,"接班人 "+to+"；"+reason);
        return Map.of("slotId",slot,"owner",owner,"offeredTo",to,"status","OFFERED");
    }

    private Map<String,Object> availability(String airport,String actor,Map<String,Object> args) {
        String person=required(args,"personId",64),reason=required(args,"reason",300);
        LocalDateTime start=time(args,"startAt"),end=time(args,"endAt");
        if(!start.isBefore(end) || !(args.get("available") instanceof Boolean available)) throw DomainError.invalid("需要有效起止时间和布尔可用状态");
        s.need("SELECT person_id FROM person_guard WHERE person_id=? AND airport=? FOR UPDATE",person,airport);
        int released=0;
        if(available) {
            // Only the verified segment is restored. Keep the remainder of each earlier absence interval.
            for(var row:s.db.queryForList("SELECT * FROM absence WHERE person_id=? AND start_at<? AND end_at>?",person,end,start)) {
                var lo=time(row,"start_at");var hi=time(row,"end_at");
                s.db.update("DELETE FROM absence WHERE person_id=? AND start_at=? AND end_at=?",person,lo,hi);
                if(lo.isBefore(start)) insertAbsence(person,lo,start,text(row,"reason"));
                if(end.isBefore(hi)) insertAbsence(person,end,hi,text(row,"reason"));
            }
        } else {
            insertAbsence(person,start,end,reason);
            for(var row:s.db.queryForList("""
                 SELECT a.slot_id FROM assignment a JOIN slot sl ON sl.slot_id=a.slot_id JOIN task t ON t.task_id=sl.task_id
                 WHERE a.person_id=? AND t.start_at<? AND t.end_at>? ORDER BY a.slot_id
                 """,person,end,start)) {
                String slot=text(row,"slot_id");
                s.history(slot,person,null,actor,"ABSENCE",reason,UUID.randomUUID().toString());
                s.db.update("DELETE FROM assignment WHERE slot_id=?",slot);
                s.db.update("UPDATE slot SET slot_version=slot_version+1 WHERE slot_id=?",slot);
                released++;
            }
        }
        s.log(airport,actor,available?"RETURN":"ABSENCE",person,start+"/"+end+" "+reason.substring(0,Math.min(240,reason.length())));
        return Map.of("personId",person,"available",available,"released",released);
    }
    private void insertAbsence(String person,LocalDateTime lo,LocalDateTime hi,String reason) {
        s.db.update("INSERT INTO absence VALUES(?,?,?,?) ON DUPLICATE KEY UPDATE reason=VALUES(reason)",person,lo,hi,reason);
    }
}
