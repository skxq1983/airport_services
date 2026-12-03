"""Additional isolated live MySQL/RabbitMQ/Spring Boot cases. Requires a disposable simulation deployment."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import time
from datetime import datetime, timezone
from urllib.error import HTTPError
from urllib.parse import quote
from urllib.request import Request, urlopen
from uuid import uuid4
from xml.etree.ElementTree import Element, SubElement, tostring

ROOT = Path(__file__).resolve().parents[1]


class Probe:
    def __init__(self, options):
        self.options = options
        self.airport = "XQA" + uuid4().hex[:5].upper()
        self.scoped = self.airport + "-S"
        self.wide = self.airport + "-W"
        self.expiring = self.airport + "-E"
        self.unknown_rank = self.airport + "-U"
        self.results = []
        self.receipts = []

    def sql(self, sql):
        env = os.environ.copy()
        env["MYSQL_PWD"] = env["MYSQL_ROOT_PASSWORD"]
        if self.options.mysql:
            cmd = [self.options.mysql, "--protocol=TCP", "-h", self.options.mysql_host, "-P", str(self.options.mysql_port)]
        else:
            cmd = ["docker", "compose", "exec", "-T", "-e", "MYSQL_PWD", "mysql", "mysql"]
        cmd += ["-uroot", "--batch", "--skip-column-names", "--default-character-set=utf8mb4", "airport"]
        child = subprocess.run(cmd, input=sql.encode("utf8"), cwd=ROOT, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=25)
        if child.returncode:
            raise RuntimeError(child.stderr.decode("utf8", errors="replace")[:800])
        return child.stdout.decode("utf8").strip()

    def http(self, base, path, body=None, *, xml=False):
        env = os.environ
        headers = {"Authorization": "Bearer " + env["INTAKE_TOKEN" if xml else "ENGINE_TOKEN"],
                   "X-Operator": "extra-dispatcher", "X-Airport": self.airport, "Idempotency-Key": uuid4().hex}
        if body is not None:
            headers["Content-Type"] = "application/xml" if xml else "application/json"
            if not xml:
                body = json.dumps(body).encode()
        request = Request(base.rstrip("/") + path, data=body, headers=headers)
        try:
            with urlopen(request, timeout=12) as resp:
                return resp.status, json.loads(resp.read())
        except HTTPError as err:
            return err.code, json.loads(err.read())

    def seed(self):
        a = self.airport
        people = [self.scoped, self.wide, self.expiring, self.unknown_rank]
        rules = []
        for direction in ["ARR", "DEP"]:
            for tpl, start, duration, role, pred in [
                ("GROUND", 0, 30, "LOAD", "NULL"), ("AFTER", 30, 10, "LOAD", "'GROUND'"),
                ("TIGHT", 15, 10, "LOAD", "'GROUND'"), ("LIMITED", 0, 30, "LOAD", "NULL"),
                ("EXTREADY",45,10,"LOAD","'EXTERNAL_OK'"),("EXTWAIT",45,10,"LOAD","'EXTERNAL_WAIT'")]:
                rules.append(f"('{a}','{direction}','{tpl}',1,'2020-01-01','2099-01-01','2020-01-01',{start},{duration},0,'{role}',1,{pred})")
            for role, count in [("LOAD", 2), ("INSPECT", 1)]:
                rules.append(f"('{a}','{direction}','PAIR',1,'2020-01-01','2099-01-01','2020-01-01',0,30,0,'{role}',{count},NULL)")
        queries = [
            "START TRANSACTION",
            f"INSERT INTO schedule_guard(airport) VALUES ('{a}')",
            f"INSERT INTO engine_operator VALUES ('{a}','extra-dispatcher','2020-01-01','2099-01-01')",
            "INSERT INTO task_rule VALUES " + ",".join(rules),
            f"INSERT INTO rule_finish_limit VALUES ('{a}','LIMITED',1,25)",
            "INSERT INTO person_guard VALUES " + ",".join(f"('{p}','{a}','{p}')" for p in people),
            "INSERT INTO roster VALUES " + ",".join(f"('{p}','2026-12-03 00:00','2026-12-05 00:00','A01')" for p in people),
            "INSERT INTO qualification VALUES " + ",".join(f"('{p}','LOAD','2026-01-01','{end}')" for p,end in
                [(self.scoped,"2027-01-01"),(self.wide,"2027-01-01"),(self.expiring,"2026-12-03 10:30:00"),(self.unknown_rank,"2027-01-01")]),
            f"INSERT INTO qualification_stand VALUES ('{self.scoped}','LOAD','A01')",
            f"INSERT INTO idle_basis VALUES ('{self.unknown_rank}','2026-12-03 00:00',FALSE)",
            f"INSERT INTO external_prerequisite VALUES ('{a}','{a}-A','EXTERNAL_OK','2026-12-03 10:45','2026-12-03 09:30','外部岗位'),('{a}','{a}-A','EXTERNAL_WAIT',NULL,'2026-12-03 09:30','外部岗位')",
            f"INSERT INTO transfer_time VALUES ('{a}','A01','A01',0),('{a}','A01','A02',6),('{a}','A02','A01',12),('{a}','A02','A02',0)",
            f"INSERT INTO shared_work VALUES ('{a}','{a}-A','GROUND','{a}-TURN','{a}-A'),('{a}','{a}-B','GROUND','{a}-TURN','{a}-A')",
            "COMMIT"
        ]
        self.sql(";\n".join(queries) + ";")

    def event(self, suffix, version, fields):
        flight = self.airport + "-" + suffix
        attrs = {"xmlns": "urn:airport:acdm:simulation:1", "flightId": flight,
                 "messageId": flight + "-" + str(version), "sourceVersion": str(version)}
        if version > 1:
            attrs["mode"] = "PATCH"
        root = Element("FlightDynamic", attrs)
        for key, value in fields.items():
            SubElement(root, key).text = value
        status, receipt = self.http(self.options.ingest, "/api/v1/acdm", tostring(root), xml=True)
        assert status in (200, 201, 202), (status,receipt)
        event_id = receipt["eventId"]
        limit = time.monotonic() + 45
        while time.monotonic() < limit:
            if self.sql(f"SELECT COUNT(*) FROM engine_inbox WHERE event_id='{event_id}' AND flight_id='{flight}' AND revision={version}") == "1":
                self.receipts.append({"flightId":flight,"eventId":event_id,"revision":version})
                return
            time.sleep(.3)
        raise AssertionError(f"队列消费未在45秒内提交 {flight}/{version}")

    def full(self, suffix, direction, day="03"):
        self.event(suffix, 1, {"Airport": self.airport, "FlightNo": "EX001", "Direction":direction,
                              "OperationDate": "2026-12-" + day, "Stand":"A01",
                              "ScheduledAt": f"2026-12-{day}T10:00:00Z", "Status":"SCHEDULED"})

    def candidates(self, slot):
        code, result = self.http(self.options.engine, "/internal/v1/slots/" + quote(slot, safe="") + "/candidates")
        assert code == 200, (code,result)
        return {x["personId"]:x for x in result["items"]}, result

    def confirm(self, slot, person):
        _, versions = self.candidates(slot)
        data = {"taskId":slot.rsplit(":",2)[0], "slotId":slot, "personId":person,
                "expectedTaskVersion":versions["taskVersion"], "expectedSlotVersion":versions["slotVersion"]}
        status, receipt = self.http(self.options.engine, "/internal/v1/assignments/confirm", data)
        assert status == 200, (status,receipt)
        return receipt["decisionId"]

    def check(self, case, predicate, observed):
        if not predicate:
            raise AssertionError(case + ": " + str(observed))
        self.results.append({"case":case,"result":"PASS","observed":observed})

    def run(self):
        self.seed()
        a = self.airport
        shared = "@" + a + "-TURN:GROUND"
        slot = shared + ":LOAD:1"
        self.full("A","ARR")
        self.full("B","DEP")
        count = self.sql(f"SELECT COUNT(DISTINCT t.task_id), COUNT(*) FROM task t JOIN task_flight l ON l.task_id=t.task_id WHERE t.task_id='{shared}' AND l.active")
        self.check("FR-01 同一共用任务关联两个已消费航段", count == "1\t2", count)
        c,_ = self.candidates(slot)
        self.check("FR-03 作业结束等于资格截止可确认", c[self.expiring]["eligible"], c[self.expiring])
        u=c[self.unknown_rank]
        self.check("FR-05 可用性已核实而班次起点未知，可派并标注次序待核",u["eligible"] and u.get("idleMinutes") is None and "待核" in u["reason"],u)
        for template,expected in [("AFTER",True),("TIGHT",False),("LIMITED",False),("EXTREADY",True),("EXTWAIT",False)]:
            values,_ = self.candidates(f"{a}-A:{template}:LOAD:1")
            self.check("FR-02 前序及完工时限 "+template, values[self.wide]["eligible"] is expected, values[self.wide])
        external=self.sql(f"SELECT COUNT(*) FROM task WHERE airport='{a}' AND template_id IN ('EXTERNAL_OK','EXTERNAL_WAIT')")
        self.check("FR-01 外部前序以条件输入，不占本系统名额",external=="0",external)
        original = self.confirm(slot,self.scoped)
        scode, frozen = self.http(self.options.engine, "/internal/v1/ledger/close", {"shiftId":"2026-12-03","reason":"模拟班末冻结"})
        assert scode==200,(scode,frozen)
        self.event("A",2,{"Status":"CANCELLED"})
        current = self.sql(f"SELECT t.flight_id,t.status,a.decision_id FROM task t JOIN slot s ON t.task_id=s.task_id JOIN assignment a ON a.slot_id=s.slot_id WHERE s.slot_id='{slot}'")
        self.check("FR-01/11 主航段撤销，共用作业与原决定仍有效", current == f"{a}-B\tACTIVE\t{original}",current)
        self.event("B",2,{"Stand":"A02"})
        active = self.sql(f"SELECT COUNT(*) FROM assignment WHERE slot_id='{slot}'")
        h = self.sql(f"SELECT action,old_person_id,reason FROM decision_history WHERE slot_id='{slot}' AND action='RELEASE'")
        self.check("FR-09 换位超出专项授权，保留原决定历史并释放失效占用",active=="0" and self.scoped in h and "专项" in h,h)
        self.event("B",3,{"Stand":"A01"})
        self.confirm(slot,self.expiring)
        self.event("B",4,{"EstimatedAt":"2026-12-03T10:05:00Z","Status":"DELAYED"})
        h = self.sql(f"SELECT reason FROM decision_history WHERE slot_id='{slot}' AND old_person_id='{self.expiring}' AND action='RELEASE'")
        self.check("FR-03/08 改时五分钟导致资格中途失效", "资格" in h,h)
        self.confirm(slot,self.wide)
        self.event("B",5,{"EstimatedAt":"2026-12-03T10:00:00Z","Status":"SCHEDULED"})
        p = self.sql(f"SELECT person_id FROM assignment WHERE slot_id='{slot}'")
        self.check("FR-08 回到原时刻不自动撤换已确认替补", p==self.wide,p)
        self.full("NEXT","ARR","04")
        n = self.sql(f"SELECT COUNT(DISTINCT operation_date),COUNT(*) FROM flight_current WHERE airport='{a}' AND flight_no='EX001'")
        self.check("FR-01/12 两个运行日同号各有航段，次日作业独立",n=="2\t3",n)
        pair = a+"-NEXT:PAIR"
        self.confirm(pair+":LOAD:1",self.wide)
        second,_=self.candidates(pair+":LOAD:2")
        inspectors,_=self.candidates(pair+":INSPECT:1")
        self.check("FR-02/06 多人多岗各占一席，同人不能同时填另一席",
                   not second[self.wide]["eligible"] and second[self.scoped]["eligible"]
                   and all(not c["eligible"] for c in inspectors.values()),
                   {"occupied":second[self.wide],"substitute":second[self.scoped],"inspection":inspectors[self.wide]})
        scode,ledger=self.http(self.options.engine,"/internal/v1/ledger?shiftId=2026-12-04")
        roles={r["roleId"]:r for r in ledger["byRole"]}
        self.check("FR-06/13 班次按岗位分列缺额",scode==200 and roles["LOAD"]["assigned"]==1 and
                   roles["INSPECT"]["assigned"]==0 and roles["INSPECT"]["missing"]==1,roles)
        self.event("B",6,{"Status":"CANCELLED"})
        h = self.sql(f"SELECT status,(SELECT COUNT(*) FROM assignment WHERE slot_id='{slot}') FROM task WHERE task_id='{shared}'")
        self.check("FR-11 最后关联航段撤销，结束共用作业",h=="CANCELLED\t0",h)
        status,saved=self.http(self.options.engine,"/internal/v1/ledger?shiftId=2026-12-03&snapshotId="+frozen["snapshotId"])
        self.check("FR-13 延后变更仍可还原班末清点的人、岗位和确认决定",status==200 and saved==frozen
                   and any(r.get("decisionId")==original and r.get("personId")==self.scoped for r in saved["seats"]),
                   {"snapshotId":frozen["snapshotId"],"atClose":saved["assigned"],"decisionId":original})

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--seed-isolated-demo",action="store_true",required=True,help="create synthetic configuration in a disposable test database")
    parser.add_argument("--env-file",type=Path)
    parser.add_argument("--mysql",help="local mysql client path; omit for docker compose")
    parser.add_argument("--mysql-host",default="127.0.0.1")
    parser.add_argument("--mysql-port",type=int,default=3306)
    parser.add_argument("--ingest",default="http://127.0.0.1:8081")
    parser.add_argument("--engine",default="http://127.0.0.1:8082")
    parser.add_argument("--output",type=Path)
    args=parser.parse_args()
    if args.env_file:
        for line in args.env_file.read_text(encoding="utf-8-sig").splitlines():
            if line and not line.startswith("#") and "=" in line:
                key,value=line.split("=",1)
                os.environ.setdefault(key,value)
    run=Probe(args)
    failed=None
    try:
        run.run()
    except Exception as exc:
        failed=f"{type(exc).__name__}: {exc}"
    report={"airport":run.airport,"recordedAt":datetime.now(timezone.utc).isoformat(),
            "result":"FAIL" if failed else "PASS","cases":run.results,"committedEvents":run.receipts}
    if failed:
        report["failure"]=failed
    output=json.dumps(report,ensure_ascii=False,indent=2)
    if args.output:
        args.output.write_text(output+"\n",encoding="utf8")
    print(output)
    return 1 if failed else 0

if __name__ == "__main__":
    sys.exit(main())
