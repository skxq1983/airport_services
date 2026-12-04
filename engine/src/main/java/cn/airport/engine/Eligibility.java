package cn.airport.engine;

import static cn.airport.engine.Values.*;
import java.time.*;
import java.util.*;
import org.springframework.stereotype.Component;

@Component
class Eligibility {
    private final Store s;
    private final TravelSchedule travel;
    Eligibility(Store s, TravelSchedule travel) {
        this.s = s;
        this.travel = travel;
    }

    record Verdict(boolean eligible, String reason, Long idleMinutes, List<DirectedTransfer.Leg> journeys) {
        static Verdict no(String reason) {
            return new Verdict(false, reason, null, List.of());
        }
    }

    void lockSources(Map<String,Object> t,String person) {
        var ids=new TreeSet<String>();
        ids.add(text(t,"flight_id"));
        for(var r:s.db.queryForList("""
          SELECT DISTINCT l.flight_id FROM task_flight l WHERE l.active=TRUE AND (l.task_id=?
            OR l.task_id IN (SELECT sl.task_id FROM assignment a JOIN slot sl ON sl.slot_id=a.slot_id WHERE a.person_id=?))
          """,t.get("task_id"),person)) ids.add(text(r,"flight_id"));
        for(var id:ids) {
            var f=s.need("SELECT revision FROM flight_current WHERE flight_id=? FOR SHARE",id);
            var c=s.one("SELECT applied_revision FROM engine_cursor WHERE flight_id=?",id);
            if(c==null || version(c,"applied_revision")!=version(f,"revision"))
                throw DomainError.conflict("航班动态正在重算 "+id);
        }
        s.need("SELECT person_id FROM person_guard WHERE airport=? AND person_id=? FOR UPDATE",t.get("airport"),person);
    }
    Verdict check(Map<String,Object> t,String person) {
        String airport=text(t,"airport"),slot=text(t,"slot_id"),stand=text(t,"stand");
        if(!"ACTIVE".equals(t.get("status"))) return Verdict.no("任务已撤销或待核");
        var current=s.one("SELECT revision FROM flight_current WHERE flight_id=?",t.get("flight_id"));
        if(current==null || version(current,"revision")!=version(t,"flight_revision")) return Verdict.no("航班动态正在重算");
        LocalDateTime start=time(t,"start_at"),end=time(t,"end_at"),deadline=time(t,"arrive_by");
        var finish=s.one("""
          SELECT l.offset_minutes,r.start_offset FROM rule_finish_limit l JOIN task_rule r
          ON r.airport=l.airport AND r.template_id=l.template_id AND r.version_no=l.version_no
          JOIN flight_current f ON f.direction=r.direction AND f.flight_id=?
          WHERE l.airport=? AND l.template_id=? AND l.version_no=? AND r.role_id=?
          """,t.get("flight_id"),airport,t.get("template_id"),t.get("rule_version"),t.get("role_id"));
        if(finish!=null && end.isAfter(start.minusMinutes(version(finish,"start_offset")).plusMinutes(version(finish,"offset_minutes"))))
            return Verdict.no("计划结束超过最晚完成时刻");
        var roster=s.one("""
          SELECT * FROM roster WHERE person_id=? AND start_at<=? AND end_at>=? ORDER BY start_at DESC LIMIT 1
          """,person,start,end);
        if(roster==null) return Verdict.no("排班在岗时段未覆盖整项作业");
        if(s.one("SELECT person_id FROM qualification WHERE person_id=? AND role_id=? AND valid_from<=? AND valid_until>=? LIMIT 1",
                person,t.get("role_id"),start,end)==null) return Verdict.no("岗位资格未覆盖作业时段");
        var allowed=s.db.queryForList("SELECT stand FROM qualification_stand WHERE person_id=? AND role_id=?",String.class,person,t.get("role_id"));
        if(!allowed.isEmpty() && !allowed.contains(stand)) return Verdict.no("机位超出人员专项授权范围");
        if(s.one("SELECT person_id FROM absence WHERE person_id=? AND start_at<? AND end_at>? LIMIT 1",person,end,start)!=null)
            return Verdict.no("该时段离岗或缺勤");
        if(t.get("predecessor")!=null) {
            var predecessor=s.one("""
                SELECT p.end_at,p.status FROM task p JOIN task_flight l ON l.task_id=p.task_id
                WHERE l.flight_id=? AND l.active=TRUE AND p.template_id=?
                """,t.get("flight_id"),t.get("predecessor"));
            if(predecessor==null) {
                var external=s.one("""
                   SELECT expected_finish FROM external_prerequisite WHERE airport=? AND flight_id=? AND condition_code=?
                   """,airport,t.get("flight_id"),t.get("predecessor"));
                if(external==null || external.get("expected_finish")==null || time(external,"expected_finish").isAfter(start))
                    return Verdict.no("前序完成条件待核或预计晚于本项开始");
            } else if(!"ACTIVE".equals(predecessor.get("status")) || time(predecessor,"end_at").isAfter(start))
                return Verdict.no("前序任务未生成、已撤销或无法在本项开始前结束");
        }
        var commitments=s.db.queryForList("""
          SELECT t.task_id,t.stand,t.start_at,t.end_at,t.arrive_by,a.review_reason,t.flight_revision,f.revision
          FROM assignment a JOIN slot sl ON sl.slot_id=a.slot_id JOIN task t ON t.task_id=sl.task_id
          JOIN flight_current f ON f.flight_id=t.flight_id WHERE a.person_id=? AND a.slot_id<>? AND t.status='ACTIVE'
          ORDER BY t.start_at,t.task_id
          """,person,slot);
        Map<String,Object> prev=null,next=null;
        for(var c:commitments) {
            LocalDateTime cs=time(c,"start_at"),ce=time(c,"end_at");
            if(cs.isBefore(end) && ce.isAfter(start)) return Verdict.no("与已确认任务时间重叠 "+c.get("task_id"));
            if(!ce.isAfter(start) && (prev==null || ce.isAfter(time(prev,"end_at")))) prev=c;
            if(!cs.isBefore(end) && next==null) next=c;
        }
        LocalDateTime departure=time(roster,"start_at");
        String origin=text(roster,"start_stand");
        // Earlier shifts are separated only if a new verified on-duty origin supersedes the previous release.
        if(prev!=null && !time(prev,"end_at").isBefore(departure)) {
            if(stale(prev)) return Verdict.no("前项已确认分工需先复核 "+prev.get("task_id"));
            departure=time(prev,"end_at");
            origin=text(prev,"stand");
        }
        var journeys = new ArrayList<DirectedTransfer.Leg>();
        var incoming = travel.resolve(airport, origin, stand, departure, deadline);
        journeys.add(incoming);
        if (!incoming.feasible()) {
            String reason = incoming.arrivalAt() == null
                ? "进场方向通行时间待核 " + origin + "→" + stand + "：" + incoming.condition()
                : "前项至本项晚到 " + -incoming.marginMinutes() + " 分钟";
            return new Verdict(false, reason, null, journeys);
        }
        if (next != null) {
            if (stale(next)) return new Verdict(false, "后项已确认分工需先复核 " + next.get("task_id"), null, journeys);
            var outgoing = travel.resolve(airport, stand, text(next,"stand"), end, time(next,"arrive_by"));
            journeys.add(outgoing);
            if (!outgoing.feasible()) {
                String reason = outgoing.arrivalAt() == null
                    ? "至后项方向通行时间待核 " + stand + "→" + next.get("stand") + "：" + outgoing.condition()
                    : "插单将使已确认后项 " + next.get("task_id") + " 晚到 " + -outgoing.marginMinutes() + " 分钟";
                return new Verdict(false, reason, null, journeys);
            }
        }
        if((prev==null || time(prev,"end_at").isBefore(time(roster,"start_at"))) &&
            s.one("SELECT person_id FROM idle_basis WHERE person_id=? AND roster_start=? AND shift_start_known=FALSE",person,roster.get("start_at"))!=null)
            return new Verdict(true,"可用时段和到位条件已核实，班次起点缺失，优选次序待核",null,journeys);
        return new Verdict(true,"在岗、资格、前后占用和双向转场均满足",Duration.between(departure,start).toMinutes(),journeys);
    }
    private static boolean stale(Map<String,Object> row) {
        return row.get("review_reason")!=null || version(row,"revision")!=version(row,"flight_revision");
    }
    List<Map<String,Object>> candidates(Map<String,Object> t) {
        var items=new ArrayList<Map<String,Object>>();
        for(var p:s.db.queryForList("SELECT * FROM person_guard WHERE airport=? ORDER BY person_id",t.get("airport"))) {
            var v=check(t,text(p,"person_id"));
            var item=new LinkedHashMap<String,Object>();
            item.put("personId",p.get("person_id"));item.put("personName",p.get("person_name"));
            item.put("eligible",v.eligible());item.put("reason",v.reason());item.put("idleMinutes",v.idleMinutes());
            item.put("journeys",v.journeys());
            items.add(item);
        }
        items.sort(Comparator.<Map<String,Object>,Boolean>comparing(i->(Boolean)i.get("eligible"),Comparator.reverseOrder())
            .thenComparing(i->(Long)i.get("idleMinutes"),Comparator.nullsLast(Comparator.reverseOrder()))
            .thenComparing(i->i.get("personId").toString()));
        return items;
    }
}
