package cn.airport.engine;

import static cn.airport.engine.Values.*;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

@Component
class CandidateEvidence {
    record Interval(LocalDateTime from,LocalDateTime until,String detail,boolean covers) {}
    record Commitment(String slot,String task,String flight,String stand,String role,
                      LocalDateTime start,LocalDateTime end,LocalDateTime due,
                      String review,String relation,boolean latest) {}
    record Requirement(String name,String status,LocalDateTime expected,String owner) {}
    record Evaluation(String person,String name,boolean eligible,String reason,Long idleMinutes,
        List<Interval> duty,List<Interval> qualifications,List<String> stands,List<Interval> absences,
        List<Commitment> commitments,List<DirectedTransfer.Leg> travel,boolean referencesLimited) {}
    record Result(String task,String slot,String role,String stand,LocalDateTime start,LocalDateTime end,
        LocalDateTime due,long taskVersion,long slotVersion,Requirement prerequisite,List<Evaluation> people) {}

    private final Store store;
    private final Eligibility eligibility;
    CandidateEvidence(Store store,Eligibility eligibility){this.store=store;this.eligibility=eligibility;}

    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ,timeout=10)
    public Result read(String airport,String actor,String slot,String person,String compare) {
        store.operator(airport,actor);
        if(person==null||person.isBlank()||person.length()>64||compare!=null&&compare.length()>64) {
            throw DomainError.invalid("需要有效人员标识");
        }
        var target=store.target(airport,slot);
        var people=new ArrayList<Evaluation>();
        people.add(evaluate(airport,target,person));
        if(compare!=null && !compare.isBlank() && !compare.equals(person))people.add(evaluate(airport,target,compare));
        return new Result(text(target,"task_id"),slot,text(target,"role_id"),text(target,"stand"),
            time(target,"start_at"),time(target,"end_at"),time(target,"arrive_by"),version(target,"task_version"),
            version(target,"slot_version"),precondition(airport,target),people);
    }

    private Evaluation evaluate(String airport,Map<String,Object> target,String person) {
        var employee=store.need("SELECT person_name FROM person_guard WHERE airport=? AND person_id=?",airport,person);
        var start=time(target,"start_at");
        var end=time(target,"end_at");
        var role=text(target,"role_id");
        var verdict=eligibility.check(target,person);
        var duty=intervals("""
            SELECT start_at,end_at,start_stand FROM roster WHERE person_id=?
              AND start_at<? AND end_at>? ORDER BY start_at DESC LIMIT 21
            """,start,end,person,end,start);
        var qualifications=intervals("""
            SELECT valid_from,valid_until,role_id FROM qualification WHERE person_id=? AND role_id=?
              AND valid_from<? AND valid_until>? ORDER BY valid_from DESC LIMIT 21
            """,start,end,person,role,end,start);
        var absence=intervals("""
            SELECT start_at,end_at,reason FROM absence WHERE person_id=?
              AND start_at<? AND end_at>? ORDER BY start_at LIMIT 21
            """,start,end,person,end,start);
        var allowed=store.db.queryForList("""
            SELECT stand FROM qualification_stand WHERE person_id=? AND role_id=? ORDER BY stand LIMIT 101
            """,String.class,person,role);
        var relevant=new LinkedHashMap<String,Commitment>();
        var overlap=commitments(target,person,"t.start_at<? AND t.end_at>?","t.start_at,s.slot_id",
            "时间重叠",21,end,start);
        for(var item:overlap)relevant.put(item.slot(),item);
        for(var item:commitments(target,person,"t.end_at<=?","t.end_at DESC,t.task_id,s.slot_id",
                "紧邻前项",1,start))relevant.put(item.slot(),item);
        for(var item:commitments(target,person,"t.start_at>=?","t.start_at,t.task_id,s.slot_id",
                "紧邻后项",1,end))relevant.put(item.slot(),item);
        boolean limited=duty.size()>20 || qualifications.size()>20 || absence.size()>20 || allowed.size()>100 || overlap.size()>20;
        return new Evaluation(person,text(employee,"person_name"),verdict.eligible(),verdict.reason(),verdict.idleMinutes(),
            head(duty,20),head(qualifications,20),head(allowed,100),head(absence,20),List.copyOf(relevant.values()),
            verdict.journeys(),limited);
    }

    private static <T> List<T> head(List<T> rows,int limit){return rows.subList(0,Math.min(limit,rows.size()));}

    private List<Interval> intervals(String sql,LocalDateTime start,LocalDateTime end,Object... args){
        return store.db.query(sql,(rs,i)->{
            var from=rs.getObject(1,LocalDateTime.class);
            var until=rs.getObject(2,LocalDateTime.class);
            return new Interval(from,until,rs.getString(3),!from.isAfter(start)&&!until.isBefore(end));
        },args);
    }

    private List<Commitment> commitments(Map<String,Object> target,String person,String predicate,
                                        String order,String relation,int limit,Object... times){
        String sql="""
            SELECT s.slot_id,t.task_id,f.flight_no,t.stand,s.role_id,t.start_at,t.end_at,t.arrive_by,
                   a.review_reason,(t.flight_revision=f.revision)
            FROM assignment a JOIN slot s ON s.slot_id=a.slot_id JOIN task t ON t.task_id=s.task_id
            JOIN flight_current f ON f.flight_id=t.flight_id AND f.airport=t.airport
            WHERE t.airport=? AND a.person_id=? AND a.slot_id<>? AND t.status='ACTIVE' AND
            """+predicate+" ORDER BY "+order+" LIMIT "+limit;
        var args=new ArrayList<>();
        args.add(target.get("airport"));
        args.add(person);
        args.add(target.get("slot_id"));
        args.addAll(List.of(times));
        return store.db.query(sql,(rs,i)->new Commitment(rs.getString(1),rs.getString(2),rs.getString(3),rs.getString(4),
            rs.getString(5),rs.getObject(6,LocalDateTime.class),rs.getObject(7,LocalDateTime.class),
            rs.getObject(8,LocalDateTime.class),rs.getString(9),relation,rs.getBoolean(10)),args.toArray());
    }

    private Requirement precondition(String airport,Map<String,Object> target) {
        String name=text(target,"predecessor");
        if(name==null)return new Requirement(null,"无前序要求",null,null);
        var internal=store.one("""
            SELECT t.end_at,t.status,t.task_id FROM task t JOIN task_flight l ON l.task_id=t.task_id
            WHERE t.airport=? AND l.flight_id=? AND l.active=TRUE AND t.template_id=?
            ORDER BY t.task_id LIMIT 1
            """,airport,target.get("flight_id"),name);
        if(internal!=null){
            var end=time(internal,"end_at");
            boolean satisfied="ACTIVE".equals(internal.get("status"))&&!end.isAfter(time(target,"start_at"));
            return new Requirement(name,satisfied?"前项计划可衔接":"前项状态或时间待核",end,text(internal,"task_id"));
        }
        var outside=store.one("""
            SELECT expected_finish,owner_unit FROM external_prerequisite WHERE airport=? AND flight_id=? AND condition_code=?
            """,airport,target.get("flight_id"),name);
        if(outside==null||outside.get("expected_finish")==null)return new Requirement(name,"外部完成时刻待核",null,
            outside==null?null:text(outside,"owner_unit"));
        var end=time(outside,"expected_finish");
        return new Requirement(name,end.isAfter(time(target,"start_at"))?"外部预计迟于要求":"外部预计可衔接",end,text(outside,"owner_unit"));
    }
}
