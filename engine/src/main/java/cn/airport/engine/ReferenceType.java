package cn.airport.engine;

import static cn.airport.engine.ReferenceField.*;
import java.util.Arrays;
import java.util.List;

enum ReferenceType {
    PEOPLE("person_guard", "人员名册", "登记人员标识与显示姓名。工号在安装范围内唯一。",
        true, "person_id",
        code("person_id","工号",64), text("person_name","姓名",80)),
    ROSTER("roster", "值班班表", "人员已登记后，添加起班机位与连续在岗时段。",
        false,"person_id,start_at",
        code("person_id","工号",64),time("start_at","上班时刻"),
        time("end_at","下班时刻"),code("start_stand","起班机位",32)),
    QUALIFICATIONS("qualification", "岗位资格", "登记人员取得某岗位资格的完整有效期。",
        false,"person_id,role_id,valid_from",
        code("person_id","工号",64),code("role_id","岗位",24),
        time("valid_from","资格生效"),time("valid_until","资格到期")),
    STANDS("qualification_stand", "专项机位授权", "登记后，该人员在本岗位仅可接授权机位任务。",
        false,"person_id,role_id,stand",
        code("person_id","工号",64),code("role_id","岗位",24),code("stand","授权机位",32)),
    BASIS("idle_basis","起班依据","标明已有班表是否具备可核实的空闲排序起点。",
        false,"person_id,roster_start",
        code("person_id","工号",64),time("roster_start","班表起点"),
        new ReferenceField("shift_start_known","起点已知",Kind.FLAG,0,0,false)),
    TRANSIT("transfer_time","常态有向转场","每一行只登记一个方向；等待、封闭与临时分钟可另行登记。",
        true,"from_stand,to_stand",
        code("from_stand","起点",32),code("to_stand","终点",32),
        number("minutes_needed","常态分钟",0,1440)),
    NOTICES("transfer_window","时段通行通知","空耗时表示封闭。有耗时时，按出发时刻选择生效通知。",
        true,"from_stand,to_stand,starts_at",
        code("from_stand","起点",32),code("to_stand","终点",32),
        time("starts_at","开始"),time("ends_at","结束"),
        number("minutes_needed","临时分钟",0,1440).nullable(),text("notice","依据",160)),
    TEMPLATES("task_rule","作业模板与岗位","一个模板版本的所有岗位一次提交；同一任务的时刻、有效期和前序须一致。",
        true,"direction,template_id,version_no,role_id",
        new ReferenceField("direction","方向",Kind.DIRECTION,0,0,false),
        code("template_id","模板",24),number("version_no","版本",1,999999),
        time("valid_from","生效"),time("valid_until","失效"),time("published_at","发布"),
        number("start_offset","开始偏移分钟",-1440,1440),number("duration_min","持续分钟",1,1440),
        number("arrive_offset","到位偏移分钟",-1440,0),code("role_id","岗位",24),
        number("capacity","名额",1,50),code("predecessor","前序",24).nullable()),
    LIMITS("rule_finish_limit","最迟完成限制","关联已登记的模板版本。偏移分钟以航班锚点计算。",
        true,"template_id,version_no",
        code("template_id","模板",24),number("version_no","版本",1,999999),
        number("offset_minutes","最迟完成偏移",-1440,2880)),
    PREREQUISITES("external_prerequisite","外部前序条件","登记本场航段的预计完成与责任单位；预计完成尚未核实可留空。",
        true,"flight_id,condition_code",
        code("flight_id","航段标识",64),code("condition_code","条件",24),
        time("expected_finish","预计完成").nullable(),time("observed_at","核实时间"),
        text("owner_unit","责任单位",80));

    final String table;
    final String title;
    final String purpose;
    final boolean hasAirport;
    final List<String> keys;
    final List<ReferenceField> fields;

    ReferenceType(String table, String title, String purpose, boolean hasAirport, String keys,
                  ReferenceField... fields) {
        this.table = table;
        this.title = title;
        this.purpose = purpose;
        this.hasAirport = hasAirport;
        this.keys = Arrays.asList(keys.split(","));
        this.fields = List.of(fields);
    }
    List<String> names() {
        return fields.stream().map(ReferenceField::name).toList();
    }

    static ReferenceType lookup(String value) {
        return Arrays.stream(values()).filter(type -> type.name().equals(value)).findFirst()
            .orElseThrow(() -> DomainError.invalid("无法识别资料类型"));
    }
}
