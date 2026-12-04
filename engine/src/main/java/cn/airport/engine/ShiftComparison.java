package cn.airport.engine;

import java.util.ArrayList;
import java.util.EnumMap;
import java.util.EnumSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.TreeMap;
import java.util.TreeSet;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

@Component
class ShiftComparison {
    enum Kind {
        NEW_SEAT, LEFT_SHIFT, CANCELLED, REACTIVATED, FILLED, RELEASED, REPLACED,
        RECONFIRMED, REVIEW_REQUIRED, REVIEW_CLEARED, FOLLOWUP, HANDOVER, RESCHEDULED, MOVED, OTHER
    }
    record Change(String field,String label,String before,String after) {}
    record Row(String slot,String task,String role,List<Kind> kinds,List<Change> changes) {}
    record Counts(long required,long assigned,long missing) {
        Counts minus(Counts other){return new Counts(required-other.required,assigned-other.assigned,missing-other.missing);}
    }
    record Balance(String role,Counts before,Counts after,Counts delta) {}
    record Comparison(String shift,String from,String to,Counts before,Counts after,
                      List<Balance> roles,int unchanged,int changed,Map<Kind,Integer> counts,
                      List<Row> rows,List<String> historicalFieldsUnavailable) {}
    private record Field(String key,String label) {}
    private static final List<Field> FIELDS=List.of(
        new Field("taskStatus","作业状态"),new Field("roleId","保障岗位"),
        new Field("personId","保障人员"),new Field("decisionId","决定编号"),
        new Field("reviewReason","复核原因"),new Field("followupOwner","缺额责任人"),
        new Field("offeredTo","拟接班人"),new Field("stand","机位"),
        new Field("startAt","作业开始"),new Field("endAt","作业结束"),
        new Field("dueAt","回查时刻"),new Field("followupReason","跟办说明"));
    private final Store store;
    private final Ledger ledger;
    ShiftComparison(Store store,Ledger ledger){this.store=store;this.ledger=ledger;}

    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Comparison read(String airport,String operator,String shift,String from,String to) {
        store.operator(airport,operator);
        if(shift==null||shift.isBlank()||shift.length()>32||from==null||from.isBlank()||from.length()>64
             ||to!=null&&to.length()>64) throw DomainError.invalid("请指定班次和起始清点记录");
        var before=ledger.read(airport,shift,from);
        Map<String,Object> after;
        if(to==null||to.isBlank()) {
            after=ledger.read(airport,shift,null);
            after.put("seats",ledger.seats(airport,shift));
        } else {
            after=ledger.read(airport,shift,to);
        }
        return compare(shift,before,after);
    }

    static Comparison compare(String shift,Map<String,Object> before,Map<String,Object> after){
        var oldSeats=index(before.get("seats"),"slotId");
        var newSeats=index(after.get("seats"),"slotId");
        var keys=new TreeSet<>(oldSeats.keySet());
        keys.addAll(newSeats.keySet());
        var rows=new ArrayList<Row>();
        var totals=new EnumMap<Kind,Integer>(Kind.class);
        var missingColumns=new TreeSet<String>();
        int unchanged=0;
        for(String key:keys) {
            var old=oldSeats.get(key);
            var now=newSeats.get(key);
            var kinds=EnumSet.noneOf(Kind.class);
            var changes=new ArrayList<Change>();
            if(old==null)kinds.add(Kind.NEW_SEAT);
            if(now==null)kinds.add(Kind.LEFT_SHIFT);
            for(var field:FIELDS) {
                if(old!=null && !old.containsKey(field.key()) || now!=null && !now.containsKey(field.key())){
                    missingColumns.add(field.label());
                    continue;
                }
                String a=value(old,field.key()),b=value(now,field.key());
                if(Objects.equals(a,b))continue;
                changes.add(new Change(field.key(),field.label(),a,b));
                if(old!=null && now!=null)classify(field.key(),a,b,old,now,kinds);
            }
            if(changes.isEmpty() && kinds.isEmpty()){unchanged++;continue;}
            if(kinds.isEmpty())kinds.add(Kind.OTHER);
            for(var category:kinds)totals.merge(category,1,Integer::sum);
            var identity=now==null?old:now;
            rows.add(new Row(key,value(identity,"taskId"),value(identity,"roleId"),List.copyOf(kinds),List.copyOf(changes)));
        }
        var oldRoles=index(before.get("byRole"),"roleId");
        var newRoles=index(after.get("byRole"),"roleId");
        var roleKeys=new TreeSet<>(oldRoles.keySet());
        roleKeys.addAll(newRoles.keySet());
        var balances=new ArrayList<Balance>();
        for(String role:roleKeys){
            var a=counts(oldRoles.get(role));var b=counts(newRoles.get(role));
            balances.add(new Balance(role,a,b,b.minus(a)));
        }
        return new Comparison(shift,value(before,"snapshotId"),value(after,"snapshotId"),counts(before),counts(after),
            balances,unchanged,rows.size(),totals,rows,List.copyOf(missingColumns));
    }

    private static void classify(String field,String old,String now,Map<String,Object> before,
                                 Map<String,Object> after,EnumSet<Kind> kinds) {
        switch(field){
            case "taskStatus" -> {
                if("CANCELLED".equals(now))kinds.add(Kind.CANCELLED);
                else if("CANCELLED".equals(old))kinds.add(Kind.REACTIVATED);
                else kinds.add(Kind.OTHER);
            }
            case "personId" -> kinds.add(old==null?Kind.FILLED:now==null?Kind.RELEASED:Kind.REPLACED);
            case "decisionId" -> {
                if(value(after,"personId")!=null && Objects.equals(value(before,"personId"),value(after,"personId")))
                    kinds.add(Kind.RECONFIRMED);
            }
            case "reviewReason" -> kinds.add(now==null?Kind.REVIEW_CLEARED:Kind.REVIEW_REQUIRED);
            case "followupOwner","dueAt","followupReason" -> kinds.add(Kind.FOLLOWUP);
            case "offeredTo" -> kinds.add(Kind.HANDOVER);
            case "stand" -> kinds.add(Kind.MOVED);
            case "startAt","endAt" -> kinds.add(Kind.RESCHEDULED);
            default -> kinds.add(Kind.OTHER);
        }
    }
    private static String value(Map<String,Object> row,String key) {
        return row==null||row.get(key)==null?null:row.get(key).toString();
    }
    private static Counts counts(Map<String,Object> row) {
        if(row==null)return new Counts(0,0,0);
        return new Counts(number(row,"required"),number(row,"assigned"),number(row,"missing"));
    }
    private static long number(Map<String,Object> row,String key) {
        return ((Number)row.get(key)).longValue();
    }

    private static Map<String,Map<String,Object>> index(Object raw,String field){
        var result=new TreeMap<String,Map<String,Object>>();
        if(!(raw instanceof List<?> records))throw DomainError.conflict("班末记录缺少 "+field+" 明细");
        for(Object entry:records){
            if(!(entry instanceof Map<?,?> item))throw DomainError.conflict("无法识别清点明细");
            var row=new LinkedHashMap<String,Object>();
            for(var pair:item.entrySet())row.put(String.valueOf(pair.getKey()),pair.getValue());
            String key=value(row,field);
            if(key==null || result.put(key,row)!=null)throw DomainError.conflict("班末记录的名额或岗位标识重复");
        }
        return result;
    }
}
