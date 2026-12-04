package cn.airport.engine;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import org.springframework.stereotype.Component;

@Component
class TemplateIntegrity {
    private final Store store;
    TemplateIntegrity(Store store) {
        this.store=store;
    }

    record VersionKey(String direction,String template,int version) {}
    record Version(String template,int number,LocalDateTime from,LocalDateTime until,String previous) {
        boolean active(LocalDateTime at) {
            return !at.isBefore(from) && at.isBefore(until);
        }
    }

    void checkUpload(String airport,ReferenceBatch batch) {
        var first=new HashMap<VersionKey,ReferenceBatch.Entry>();
        var locked=new HashMap<VersionKey,Set<String>>();
        List<String> common=List.of("valid_from","valid_until","published_at","start_offset",
            "duration_min","arrive_offset","predecessor");
        for (var row : batch.entries()) {
            var key=new VersionKey(row.text("direction"),row.text("template_id"),(int)row.values().get("version_no"));
            var initial=first.putIfAbsent(key,row);
            if (initial!=null) {
                for (String field : common) {
                    if (!java.util.Objects.equals(initial.values().get(field),row.values().get(field))) {
                        row.fail("同一版本的岗位行与第 "+initial.line()+" 行的 "+field+" 不一致");
                    }
                }
            }
            var roles=locked.computeIfAbsent(key,k->new HashSet<>(store.db.queryForList("""
                SELECT role_id FROM task_rule WHERE airport=? AND direction=? AND template_id=? AND version_no=?
                """,String.class,airport,k.direction(),k.template(),k.version())));
            if (!roles.isEmpty() && !roles.contains(row.text("role_id"))) {
                row.fail("已有版本的名额结构已固定，新增岗位须使用新版本号");
            }
        }
    }

    void checkGraphs(String airport,ReferenceBatch batch) {
        Set<String> directions=new HashSet<>();
        batch.entries().forEach(row->directions.add(row.text("direction")));
        for (String direction : directions) {
            List<Version> rules=store.db.query("""
                SELECT DISTINCT template_id,version_no,valid_from,valid_until,predecessor
                FROM task_rule WHERE airport=? AND direction=?
                ORDER BY template_id,version_no LIMIT 2001
                """,(rs,i)->new Version(rs.getString(1),rs.getInt(2),
                    rs.getObject(3,LocalDateTime.class),rs.getObject(4,LocalDateTime.class),rs.getString(5)),
                    airport,direction);
            if (rules.size()>2000) throw DomainError.invalid("单方向历史规则超过在线核查范围，需分期整理");
            var boundaries=new TreeSet<LocalDateTime>();
            for (var rule : rules) {
                boundaries.add(rule.from());
                boundaries.add(rule.until());
            }
            for (var instant : boundaries) {
                // Include every simultaneously valid version. Existing tasks may remain pinned to an older version.
                var edges=new HashMap<String,Set<String>>();
                for (var rule : rules) {
                    if (!rule.active(instant)) continue;
                    edges.computeIfAbsent(rule.template(),key->new HashSet<>());
                    if (rule.previous()!=null) edges.get(rule.template()).add(rule.previous());
                }
                detectCycle(edges,instant);
            }
        }
    }

    static void detectCycle(Map<String,Set<String>> edges,LocalDateTime instant) {
        // Kahn's algorithm avoids recursive stack growth on a long maintenance chain.
        var counts=new HashMap<String,Integer>();
        edges.keySet().forEach(node->counts.put(node,0));
        for (var predecessors : edges.values()) {
            for (String node : predecessors) if (counts.containsKey(node)) counts.merge(node,1,Integer::sum);
        }
        var open=new java.util.ArrayDeque<String>();
        counts.forEach((node,in)->{ if (in==0) open.add(node); });
        int processed=0;
        while (!open.isEmpty()) {
            var node=open.remove();
            processed++;
            for (var previous : edges.getOrDefault(node,Set.of())) {
                if (counts.containsKey(previous) && counts.merge(previous,-1,Integer::sum)==0) open.add(previous);
            }
        }
        if (processed!=counts.size()) {
            List<String> unresolved=new ArrayList<>();
            counts.forEach((node,count)->{if (count>0) unresolved.add(node);});
            unresolved.sort(String::compareTo);
            String examples=String.join("、",unresolved.stream().limit(6).toList());
            throw DomainError.invalid("有效期内前序关系成环，涉及模板待核：" + examples + "；时刻 " + instant);
        }
    }
}
