package cn.airport.engine;

import static cn.airport.engine.Values.sha;
import java.sql.Timestamp;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;
import org.springframework.stereotype.Component;
import tools.jackson.databind.ObjectMapper;

@Component
class ReferenceCorrection {
    record Difference(String field,String label,String before,String after) {}
    record State(Map<String,Object> old,List<Difference> differences) {}
    record Review(String fingerprint,List<State> rows) {}
    private final Store store;
    private final ReferenceRepository repository;
    private final ObjectMapper json;
    private static final Set<ReferenceType> ALLOWED=Set.of(ReferenceType.PEOPLE,ReferenceType.ROSTER,
        ReferenceType.QUALIFICATIONS,ReferenceType.BASIS,ReferenceType.TRANSIT,ReferenceType.NOTICES,
        ReferenceType.LIMITS,ReferenceType.PREREQUISITES);

    ReferenceCorrection(Store store,ReferenceRepository repository,ObjectMapper json){
        this.store=store;
        this.repository=repository;
        this.json=json;
    }
    boolean allowed(ReferenceType type){return ALLOWED.contains(type);}

    Review review(String airport,ReferenceBatch batch){
        var type=batch.type();
        if(!allowed(type))throw DomainError.invalid("此资料通过新增版本或授权行维护，不支持覆盖原行");
        var details=new ArrayList<State>();
        var facts=new ArrayList<List<String>>();
        for(var row:batch.entries()){
            repository.requireLinks(type,airport,row);
            var old=repository.previous(type,airport,row);
            if(old==null)row.fail("更正仅适用于原表中已存在的业务键");
            List<String> changed=ReferenceRepository.changedFields(type,old,row);
            List<Difference> differences=new ArrayList<>();
            List<String> ordered=new ArrayList<>();
            for(var field:type.fields){
                String before=display(old.get(field.name()));
                ordered.add(before);
                if(changed.contains(field.label())) {
                    if(type.keys.contains(field.name()))row.fail("业务键不能在原行更正");
                    differences.add(new Difference(field.name(),field.label(),before,display(row.values().get(field.name()))));
                }
            }
            facts.add(ordered);
            details.add(new State(old,differences));
        }
        return new Review(sha(json.writeValueAsString(facts)),details);
    }
    private static String display(Object value){
        if(value==null)return null;
        if(value instanceof Timestamp stamp)return stamp.toLocalDateTime().toString();
        return value.toString();
    }

    void update(String airport,ReferenceType type,ReferenceBatch.Entry entry,State state){
        if(state.differences().isEmpty())return;
        var changes=state.differences().stream().map(Difference::field).toList();
        String set=changes.stream().map(field->field+"=?").collect(Collectors.joining(","));
        var params=new ArrayList<>();
        changes.forEach(field->params.add(entry.values().get(field)));
        String where=type.keys.stream().map(field->field+"=?").collect(Collectors.joining(" AND "));
        type.keys.forEach(field->params.add(entry.values().get(field)));
        if(type.hasAirport){
            where+=" AND airport=?";
            params.add(airport);
        }
        int affected=store.db.update("UPDATE "+type.table+" SET "+set+" WHERE "+where,params.toArray());
        if(affected!=1)entry.fail("原行已被其他维护操作改变");
    }

    void checkFinal(ReferenceBatch batch){
        if(batch.type()!=ReferenceType.ROSTER)return;
        // Examine the final whole batch so two adjoining rows may be adjusted together atomically.
        for(var row:batch.entries()){
            if(store.one("""
                SELECT 1 FROM roster
                WHERE person_id=? AND start_at<>? AND start_at<? AND end_at>? LIMIT 1
                """,row.text("person_id"),row.instant("start_at"),row.instant("end_at"),row.instant("start_at"))!=null) {
                row.fail("更正后的值班区间与其他班段重叠");
            }
        }
    }
}
