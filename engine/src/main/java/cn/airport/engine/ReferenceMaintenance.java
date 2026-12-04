package cn.airport.engine;

import static cn.airport.engine.Values.*;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.ObjectMapper;

@Service
class ReferenceMaintenance {
    private final Store store;
    private final ReferenceRepository repository;
    private final TemplateIntegrity templates;
    private final ReferenceCorrection corrections;
    private final Eligibility eligibility;
    private final TransactionTemplate transactions;
    private final ObjectMapper json;

    ReferenceMaintenance(Store store, ReferenceRepository repository, TemplateIntegrity templates, ReferenceCorrection corrections,
                         Eligibility eligibility, PlatformTransactionManager manager, ObjectMapper json) {
        this.store=store;
        this.repository=repository;
        this.templates=templates;this.corrections=corrections;
        this.eligibility=eligibility;
        this.transactions=new TransactionTemplate(manager);
        this.transactions.setTimeout(40);
        this.json=json;
    }

    List<Map<String,Object>> catalog(String airport,String operator) {
        repository.requireSteward(airport,operator);
        List<Map<String,Object>> result=new ArrayList<>();
        for (var type : ReferenceType.values()) {
            List<Map<String,Object>> columns=new ArrayList<>();
            for (var field : type.fields) {
                columns.add(Map.of("name",field.name(),"title",field.label(),"hint",field.hint(),
                    "optional",field.optional(),"key",type.keys.contains(field.name())));
            }
            result.add(Map.of("id",type.name(),"title",type.title,"purpose",type.purpose,"columns",columns,"correctable",corrections.allowed(type)));
        }
        return result;
    }

    Map<String,Object> receipt(String airport,String actor,String key) {
        repository.requireSteward(airport,actor);
        if(key==null||!key.matches("[A-Za-z0-9_.:-]{1,100}"))throw DomainError.invalid("资料操作编号无效");
        var row=store.one("""
            SELECT response_json,DATE_FORMAT(created_at,'%Y-%m-%dT%H:%i:%sZ') AS recorded
            FROM command_receipt WHERE airport=? AND operator_id=? AND request_id=?
            """,airport,actor,key);
        if(row==null)throw DomainError.missing();
        @SuppressWarnings("unchecked")
        Map<String,Object> result=json.readValue(text(row,"response_json"),Map.class);
        if(!Boolean.TRUE.equals(result.get("committed"))||!result.containsKey("type")||!result.containsKey("rows"))
            throw DomainError.missing();
        return Map.of("operator",actor,"request",key,"recordedAt",row.get("recorded"),"result",result);
    }

    Map<String,Object> run(boolean commit,String airport,String actor,String requestId,Map<String,Object> body) {
        String typeId=required(body,"type",32);
        var type=ReferenceType.lookup(typeId);
        if (!(body.get("csv") instanceof String csv)) throw DomainError.invalid("缺少资料文件内容");
        String mode=body.containsKey("mode")?required(body,"mode",12):"ADD";
        if(!java.util.Set.of("ADD","CORRECT").contains(mode))throw DomainError.invalid("资料登记模式无效");
        boolean correct=mode.equals("CORRECT");
        String reason=correct?required(body,"reason",160):"";
        String contentHash=sha(typeId+"\n"+mode+"\n"+reason+"\n"+csv);
        if (requestId==null || !requestId.matches("[A-Za-z0-9_.:-]{1,100}")) {
            throw DomainError.invalid("缺少有效操作编号");
        }
        String proof=commit?required(body,"preview",128):null;
        String signature=sha("reference/commit\n"+contentHash+"\n"+proof);
        var batch=ReferenceBatch.parse(type,csv);
        return transactions.execute(status->{
            store.lockAirport(airport);
            repository.requireSteward(airport,actor);
            if (commit) {
                var prior=store.one("""
                    SELECT digest,response_json FROM command_receipt
                    WHERE airport=? AND operator_id=? AND request_id=?
                    """,airport,actor,requestId);
                if (prior!=null) {
                    if (!signature.equals(prior.get("digest"))) throw DomainError.conflict("该操作编号已用于其他资料");
                    @SuppressWarnings("unchecked")
                    Map<String,Object> saved=json.readValue(text(prior,"response_json"),Map.class);
                    return saved;
                }
            }
            long revision=version(store.need("SELECT schedule_version FROM schedule_guard WHERE airport=?",airport),"schedule_version");
            var review=correct?corrections.review(airport,batch):null;
            String beforeHash=review==null?"":review.fingerprint();
            String expected=sha(beforeHash+"\n"+airport+"\n"+actor+"\n"+contentHash+"\n"+revision);
            if (commit && !Objects.equals(expected,proof)) throw DomainError.conflict("资料或班次已变化，请再次预检");
            if (type==ReferenceType.TEMPLATES) templates.checkUpload(airport,batch);
            var monitor=effectiveBefore(airport,type,correct);
            int updated=0,index=0;
            int inserted=0;
            int identical=0;
            var rows=new ArrayList<Map<String,Object>>();
            for (var entry : batch.entries()) {
                if (correct) {
                    var state=review.rows().get(index++);
                    if(state.differences().isEmpty()){
                        identical++;
                        rows.add(Map.of("line",entry.line(),"result","一致"));
                    }else{
                        corrections.update(airport,type,entry,state);
                        updated++;
                        rows.add(Map.of("line",entry.line(),"result",commit?"已更正":"拟更正","changes",state.differences()));
                    }
                    continue;
                }
                repository.requireLinks(type,airport,entry);
                var previous=repository.previous(type,airport,entry);
                if (previous!=null) {
                    var changes=ReferenceRepository.changedFields(type,previous,entry);
                    if (!changes.isEmpty()) entry.fail("已有资料与此行不同，涉及："+String.join("、",changes));
                    identical++;
                    rows.add(Map.of("line",entry.line(),"result","一致"));
                } else {
                    repository.requireNewRow(type,entry);
                    repository.insert(type,airport,entry);
                    inserted++;
                    rows.add(Map.of("line",entry.line(),"result",commit?"已登记":"拟登记"));
                }
            }
            if (inserted+updated>0) {
                if(correct)corrections.checkFinal(batch);
                if (type==ReferenceType.TEMPLATES) templates.checkGraphs(airport,batch);
                protect(airport,monitor);
            }
            var result=new LinkedHashMap<String,Object>();
            result.put("type",type.name());
            result.put("inserted",inserted);
            result.put("updated",updated);
            result.put("reason",reason);
            result.put("identical",identical);
            result.put("checkedAssignments",monitor.size());
            result.put("committed",commit);
            result.put("preview",expected);
            result.put("rows",rows);
            if (commit) {
                store.db.update("INSERT INTO command_receipt VALUES(?,?,?,?,?,UTC_TIMESTAMP(6))",
                    airport,actor,requestId,signature,json.writeValueAsString(result));
                if (inserted+updated>0) {
                    store.log(airport,actor,"REFERENCE_IMPORT",type.name(),"新增 "+inserted+"，更正 "+updated+"。"+reason+"。摘要 "+contentHash);
                    store.changed(airport);
                }
            } else status.setRollbackOnly();
            return result;
        });
    }

    record Occupation(String person,String slot) {}
    private List<Occupation> effectiveBefore(String airport,ReferenceType type,boolean correcting) {
        if (type==ReferenceType.PEOPLE || !correcting && (type==ReferenceType.TEMPLATES
                || type==ReferenceType.QUALIFICATIONS || type==ReferenceType.BASIS
                || type==ReferenceType.TRANSIT)) return List.of();
        var actual=store.db.query("""
            SELECT a.person_id,a.slot_id FROM task t JOIN slot s ON s.task_id=t.task_id
            JOIN assignment a ON a.slot_id=s.slot_id
            WHERE t.airport=? AND t.status='ACTIVE' AND a.review_reason IS NULL
            ORDER BY a.slot_id LIMIT 251
            """,(rs,i)->new Occupation(rs.getString(1),rs.getString(2)),airport);
        if (actual.size()>250) throw DomainError.conflict("当前有效分工超过在线逐项复核上限，需选择较低负荷的维护时段");
        var effective=new ArrayList<Occupation>();
        for (var occupied : actual) {
            var target=store.target(airport,occupied.slot());
            if (eligibility.check(target,occupied.person()).eligible()) effective.add(occupied);
        }
        return effective;
    }

    private void protect(String airport,List<Occupation> occupations) {
        for (var occupied : occupations) {
            var target=store.target(airport,occupied.slot());
            var after=eligibility.check(target,occupied.person());
            if (!after.eligible()) {
                throw DomainError.conflict("资料会使已确认名额 "+occupied.slot()+" 失效："+after.reason()+"。请先协调原分工");
            }
        }
    }
}
