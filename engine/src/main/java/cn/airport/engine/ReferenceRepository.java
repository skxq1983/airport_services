package cn.airport.engine;

import java.math.BigDecimal;
import java.sql.Timestamp;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.stream.Collectors;
import org.springframework.stereotype.Component;

@Component
class ReferenceRepository {
    private final Store store;
    ReferenceRepository(Store store) {
        this.store = store;
    }

    void requireSteward(String airport,String actor) {
        store.operator(airport,actor);
        if (store.one("""
            SELECT operator_id FROM reference_steward
            WHERE airport=? AND operator_id=? AND UTC_TIMESTAMP()>=valid_from AND UTC_TIMESTAMP()<valid_until
            """, airport,actor)==null) {
            throw new DomainError(403,"当前调度席没有基础资料维护授权");
        }
    }

    Map<String,Object> previous(ReferenceType type,String airport,ReferenceBatch.Entry entry) {
        var keys = new ArrayList<>(type.keys);
        var args = new ArrayList<>(type.keys.stream().map(entry.values()::get).toList());
        if (type.hasAirport) {
            keys.add("airport");
            args.add(airport);
        }
        // Every SQL identifier is supplied by the fixed ReferenceType catalog.
        String predicates = keys.stream().map(k->k+"=?").collect(Collectors.joining(" AND "));
        return store.one("SELECT * FROM "+type.table+" WHERE "+predicates+" FOR SHARE",args.toArray());
    }

    void insert(ReferenceType type,String airport,ReferenceBatch.Entry entry) {
        var columns = new ArrayList<>(type.names());
        var values = new ArrayList<>(entry.values().values());
        if (type.hasAirport) {
            columns.add("airport");
            values.add(airport);
        }
        String placeholders = String.join(",",Collections.nCopies(columns.size(),"?"));
        store.db.update("INSERT INTO "+type.table+" ("+String.join(",",columns)+") VALUES ("+
            placeholders+")", values.toArray());
    }

    static List<String> changedFields(ReferenceType type,Map<String,Object> old,ReferenceBatch.Entry entry) {
        var diffs=new ArrayList<String>();
        for (var field : type.fields) {
            Object before=old.get(field.name()),after=entry.values().get(field.name());
            if (before instanceof Timestamp stamp) before=stamp.toLocalDateTime();
            if (field.kind()==ReferenceField.Kind.FLAG && before instanceof Number number) {
                before=number.intValue()!=0;
            }
            boolean same;
            if (before instanceof Number a && after instanceof Number b) {
                same=new BigDecimal(a.toString()).compareTo(new BigDecimal(b.toString()))==0;
            } else {
                same=Objects.equals(before,after);
            }
            if (!same) diffs.add(field.label());
        }
        return List.copyOf(diffs);
    }

    void requireLinks(ReferenceType type,String airport,ReferenceBatch.Entry entry) {
        Object person=entry.values().get("person_id");
        if (person!=null) {
            var actual=store.one("SELECT airport FROM person_guard WHERE person_id=? FOR SHARE",person);
            if (type==ReferenceType.PEOPLE) {
                if (actual!=null && !airport.equals(actual.get("airport"))) entry.fail("工号不可使用");
            } else if (actual==null || !airport.equals(actual.get("airport"))) {
                entry.fail("本场人员名册没有此工号");
            }
        }
        switch (type) {
            case BASIS -> check(entry,"找不到对应人员的班表起始记录",
                "SELECT 1 FROM roster WHERE person_id=? AND start_at=?",person,entry.instant("roster_start"));
            case STANDS -> check(entry,"须先登记该人员的岗位资格",
                "SELECT 1 FROM qualification WHERE person_id=? AND role_id=? LIMIT 1",person,entry.text("role_id"));
            case NOTICES -> check(entry,"须先登记该方向的常态通行分钟",
                "SELECT 1 FROM transfer_time WHERE airport=? AND from_stand=? AND to_stand=?",
                airport,entry.text("from_stand"),entry.text("to_stand"));
            case LIMITS -> check(entry,"找不到本场对应模板和版本",
                "SELECT 1 FROM task_rule WHERE airport=? AND template_id=? AND version_no=? LIMIT 1",
                airport,entry.text("template_id"),entry.values().get("version_no"));
            case PREREQUISITES -> check(entry,"找不到本场航段",
                "SELECT 1 FROM flight_current WHERE airport=? AND flight_id=?",
                airport,entry.text("flight_id"));
            default -> { }
        }
    }

    void requireNewRow(ReferenceType type,ReferenceBatch.Entry entry) {
        if (type==ReferenceType.ROSTER && store.one("""
            SELECT 1 FROM roster WHERE person_id=? AND start_at<? AND end_at>? LIMIT 1
            """, entry.text("person_id"),entry.instant("end_at"),entry.instant("start_at"))!=null) {
            entry.fail("与已有值班时段重叠");
        }
        if (type==ReferenceType.TEMPLATES && entry.text("template_id").equals(entry.text("predecessor"))) {
            entry.fail("模板不能依赖自身");
        }
    }

    private void check(ReferenceBatch.Entry entry,String failure,String sql,Object...args) {
        if (store.one(sql,args)==null) entry.fail(failure);
    }
}
