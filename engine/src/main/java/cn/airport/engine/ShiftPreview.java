package cn.airport.engine;

import static cn.airport.engine.Values.text;
import static cn.airport.engine.Values.version;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/** Proposals reserve within this transaction only. All provisional reservations roll back. */
@Service
class ShiftPreview {
    private final Store store;
    private final Eligibility eligibility;
    private final TransactionTemplate tx;
    private static final int MAX_SLOTS=12;
    private static final int MAX_PEOPLE=35;
    private static final int CHECK_BUDGET=480;

    ShiftPreview(Store store,Eligibility eligibility,PlatformTransactionManager manager) {
        this.store=store;
        this.eligibility=eligibility;
        this.tx=new TransactionTemplate(manager);
        this.tx.setTimeout(30);
    }

    record Seat(String slotId,String taskId,String roleId,String stand,LocalDateTime starts,
                LocalDateTime ends,long slotVersion,long taskVersion) {}
    record Choice(String personId,String personName,Long idleMinutes,String reason) {}
    record Proposal(Seat seat,Choice person,String reason,int availableWhenChosen) {}
    record Plan(String shift,long scheduleVersion,int protectedSeats,int scanned,int totalOpen,
                boolean limited,List<Proposal> proposals) {}
    record Options(Seat seat,List<Choice> choices,Map<String,Integer> excluded) {}

    Plan preview(String airport,String operator,String shift) {
        if (shift==null || shift.isBlank() || shift.length()>32) throw DomainError.invalid("请输入有效班次");
        return tx.execute(status->{
            // Take the same mutex as confirmation to read a consistent assignment/command boundary.
            store.lockAirport(airport);
            store.operator(airport,operator);
            int population=store.db.queryForObject(
                "SELECT COUNT(*) FROM person_guard WHERE airport=?",Integer.class,airport);
            if (population>MAX_PEOPLE) throw DomainError.invalid("联合试排支持每站最多 35 人；请使用逐名额候选");
            var people=store.db.queryForList("""
                SELECT person_id,person_name FROM person_guard WHERE airport=? ORDER BY person_id
                """,airport);
            long scheduleVersion=version(store.need("SELECT schedule_version FROM schedule_guard WHERE airport=?",airport),"schedule_version");
            var counts=store.need("""
                SELECT COUNT(*) total,COUNT(a.slot_id) occupied FROM task t
                JOIN slot s ON s.task_id=t.task_id LEFT JOIN assignment a ON a.slot_id=s.slot_id
                WHERE t.airport=? AND t.shift_id=? AND t.status='ACTIVE'
                """,airport,shift);
            int existing=((Number)counts.get("occupied")).intValue();
            int totalOpen=((Number)counts.get("total")).intValue()-existing;
            List<Seat> waiting=new ArrayList<>(store.db.query("""
                SELECT s.slot_id,t.task_id,s.role_id,t.stand,t.start_at,t.end_at,s.slot_version,t.task_version
                FROM task t JOIN slot s ON s.task_id=t.task_id LEFT JOIN assignment a ON a.slot_id=s.slot_id
                WHERE t.airport=? AND t.shift_id=? AND t.status='ACTIVE' AND a.slot_id IS NULL
                ORDER BY t.arrive_by,t.start_at,t.task_id,s.role_id,s.slot_no LIMIT 12
                """,(rs,i)->new Seat(rs.getString(1),rs.getString(2),rs.getString(3),rs.getString(4),
                    rs.getObject(5,LocalDateTime.class),rs.getObject(6,LocalDateTime.class),rs.getLong(7),rs.getLong(8)),
                airport,shift));
            int examined=waiting.size();
            int budget=CHECK_BUDGET;
            var output=new ArrayList<Proposal>();
            while (!waiting.isEmpty()) {
                int cost=waiting.size()*people.size();
                if (cost>budget) break;
                budget-=cost;
                var options=new ArrayList<Options>();
                for (Seat seat:waiting) options.add(options(airport,seat,people));
                // Complete impossible seats first; among feasible seats protect scarce qualifications.
                options.sort(Comparator.comparingInt((Options o)->o.choices().size())
                    .thenComparing(o->o.seat().starts()).thenComparing(o->o.seat().slotId()));
                Options next=options.getFirst();
                waiting.remove(next.seat());
                if (next.choices().isEmpty()) {
                    output.add(new Proposal(next.seat(),null,summary(next.excluded()),0));
                    continue;
                }
                Choice chosen=select(next);
                reserve(next.seat(),chosen,operator);
                output.add(new Proposal(next.seat(),chosen,"按稀缺岗位优先试排，并复核当前前后转场",next.choices().size()));
            }
            boolean limited=totalOpen>examined || !waiting.isEmpty();
            for (Seat seat:waiting) output.add(new Proposal(seat,null,"本次核算额度已用完，请逐名额查看",0));
            output.sort(Comparator.comparing((Proposal p)->p.seat().starts()).thenComparing(p->p.seat().slotId()));
            status.setRollbackOnly();
            return new Plan(shift,scheduleVersion,existing,examined,totalOpen,limited,List.copyOf(output));
        });
    }

    private Options options(String airport,Seat seat,List<Map<String,Object>> people) {
        var target=store.target(airport,seat.slotId());
        var available=new ArrayList<Choice>();
        var blocked=new LinkedHashMap<String,Integer>();
        for (var person:people) {
            String id=text(person,"person_id");
            var verdict=eligibility.check(target,id);
            if (verdict.eligible()) {
                available.add(new Choice(id,text(person,"person_name"),verdict.idleMinutes(),verdict.reason()));
            } else blocked.merge(verdict.reason(),1,Integer::sum);
        }
        return new Options(seat,available,blocked);
    }

    private static Choice select(Options target) {
        return target.choices().stream().min(Comparator
            .comparing(Choice::idleMinutes,Comparator.nullsLast(Comparator.reverseOrder()))
            .thenComparing(Choice::personId)).orElseThrow();
    }

    private static String summary(Map<String,Integer> reasons) {
        if (reasons.isEmpty()) return "本场尚无人员名册";
        return reasons.entrySet().stream().sorted(Map.Entry.<String,Integer>comparingByValue().reversed()
            .thenComparing(Map.Entry.comparingByKey())).limit(3)
            .map(entry->entry.getValue()+" 人："+entry.getKey()).collect(java.util.stream.Collectors.joining("；"));
    }

    private void reserve(Seat seat,Choice choice,String operator) {
        // A plain insert can never replace a current seat. No decision history or slot versions are modified.
        store.db.update("""
            INSERT INTO assignment(slot_id,person_id,operator_id,confirmed_at,decision_id)
            VALUES(?,?,?,UTC_TIMESTAMP(6),?)
            """,seat.slotId(),choice.personId(),operator,UUID.randomUUID().toString());
    }
}
