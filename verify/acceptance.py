"""Black-box dispatch acceptance against the real Web and A-CDM HTTP entry points."""
import argparse
import base64
import json
import os
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import quote, urlencode
from urllib.request import Request, urlopen
from xml.etree import ElementTree as ET

DAY = "2026-12-03"

def request(url, data=None, headers=None):
    req = Request(url, data=data, headers=headers or {})
    try:
        with urlopen(req, timeout=15) as res:
            return res.status, json.load(res)
    except HTTPError as err:
        raw = err.read().decode()
        try:
            raw = json.loads(raw)
        except ValueError:
            pass
        return err.code, raw

def expect(status_and_data, allowed=(200,)):
    status, data = status_and_data
    if status not in allowed:
        raise RuntimeError(f"HTTP {status}, expected {allowed}: {data}")
    return data

def check(condition, message):
    if not condition:
        raise AssertionError(message)

class Suite:
    def __init__(self, args):
        params = {} if not args.env_file else dict(line.split("=", 1) for line in args.env_file.read_text(encoding="utf-8-sig").splitlines() if line.strip() and not line.startswith("#"))
        self.env = {**params, **os.environ}
        self.web, self.ingest = args.web.rstrip("/"), args.ingest.rstrip("/")
        self.tag = uuid.uuid4().hex[:7].upper()
        self.rows, self.events, self.decisions = [], [], {}
        self.report = args.report
        self.scope = "本次模拟机场数据，仅调度员确认前及确认动作；FR-07现场操作属于后续阶段"
    def save(self):
        self.report.parent.mkdir(parents=True, exist_ok=True)
        self.report.write_text(json.dumps(dict(run=self.tag, scope=self.scope, checks=self.rows, ingress=self.events, decisions=self.decisions), ensure_ascii=False, indent=2), encoding="utf-8")
    def record(self, rid, title, evidence):
        self.rows.append(dict(id=rid, result="BOUNDARY_PASS" if rid=="FR-07" else "PASS", case=title, evidence=evidence))
        self.save()
        print(rid, self.rows[-1]["result"], flush=True)
    def api(self, route, args=None, who="dispatcher", key=None):
        var = {"dispatcher":"WEB_PASSWORD","viewer":"WEB_VIEWER_PASSWORD","relief":"WEB_RELIEF_PASSWORD"}[who]
        auth = base64.b64encode((who+":"+self.env[var]).encode()).decode()
        headers = {"Authorization":"Basic "+auth, "X-Requested-With":"dispatch-web"}
        data = None
        if args is not None:
            data = json.dumps(args, ensure_ascii=False).encode()
            headers.update({"Content-Type":"application/json", "Idempotency-Key": key or uuid.uuid4().hex})
        return request(self.web+"/api/v1/"+route, data, headers)
    def leg(self, name):
        return "SIM-"+self.tag+"-"+name
    def send(self, name, anchor, stand, version=1, status="SCHEDULED"):
        flight = self.leg(name)
        msg = f"{flight}-{version}"
        root = ET.Element("FlightDynamic", xmlns="urn:airport:acdm:simulation:1", messageId=msg, flightId=flight, sourceVersion=str(version))
        fields = dict(Airport="SIM",FlightNo="MU"+str(3000+sum(map(ord,name))),Direction="DEP",OperationDate=DAY,
                      Stand=stand,ScheduledAt=DAY+"T"+anchor+":00Z",Status=status)
        for field, val in fields.items():
            ET.SubElement(root,field).text=val
        result=expect(request(self.ingest+"/api/v1/acdm", ET.tostring(root, encoding="utf-8"), {"Content-Type":"application/xml","Authorization":"Bearer "+self.env["INTAKE_TOKEN"]}), (200,201))
        self.events.append(dict(flight=flight,message=msg,receipt=result))
        self.save()
        return result
    def detail(self,name):
        return expect(self.api("tasks/"+quote(self.leg(name)+":GROUND",safe="")))
    def wait(self,name,revision=1):
        deadline=time.monotonic()+60
        while time.monotonic()<deadline:
            data=expect(self.api("tasks?"+urlencode({"flightId":self.leg(name)})))
            if data["items"] and data["items"][0]["flightRevision"]==revision:
                return self.detail(name)
            time.sleep(.3)
        raise TimeoutError(f"No consumer result for {self.leg(name)} revision {revision}: {data}")
    def candidates(self,name):
        t=self.detail(name)
        path="tasks/"+quote(t["taskId"],safe="")+"/candidates?"+urlencode({"slotId":t["slots"][0]["slotId"]})
        return expect(self.api(path))["items"]
    def payload(self,name,who):
        t=self.detail(name); s=t["slots"][0]
        return dict(taskId=t["taskId"],slotId=s["slotId"],personId=who,expectedTaskVersion=t["taskVersion"],expectedSlotVersion=s["slotVersion"],reason="模拟班次调度复核")
    def history(self,name):
        return expect(self.api("history?"+urlencode({"taskId":self.detail(name)["taskId"]})))["items"]
    def snapshot(self,name):
        t=self.detail(name)
        keys=("slotId","slotVersion","personId","operatorId","confirmedAt","decisionId")
        return {"slot":{k:t["slots"][0][k] for k in keys},"assigned":t["assigned"],"missing":t["missing"],"history":self.history(name)}
    def run(self):
        ledger=lambda:expect(self.api("ledger?shiftId="+DAY))
        baseline=ledger()
        check(baseline["required"]==0, "Run on a fresh isolated SIM deployment with empty task list. A prior rehearsal is present.")
        first=self.send("BASE","10:00","A01")
        t=self.wait("BASE")
        replay=self.send("BASE","10:00","A01")
        flights=expect(self.api("flights?"+urlencode({"flightId":self.leg("BASE")})))["items"]
        tasks=expect(self.api("tasks?"+urlencode({"flightId":self.leg("BASE")})))["items"]
        check(replay["duplicate"] and first["eventId"]==replay["eventId"] and len(flights)==len(tasks)==1 and flights[0]["revision"]==flights[0]["appliedRevision"]==1,"Duplicate or consumer correlation mismatch")
        self.record("FR-01","同一模拟航班重报，两次回执指向同一事件，只生成一项保障任务", {"eventId":first["eventId"], "leg":flights[0]["flightId"],"appliedRevision":flights[0]["appliedRevision"],"taskCount":len(tasks)})
        check(t["required"]==1 and t["missing"]==1 and t["slots"][0]["roleId"]=="LOAD" and t["startAt"].endswith("10:00:00Z") and t["endAt"].endswith("10:30:00Z"),"Rule window/role/capacity")
        self.record("FR-02","按模拟规则生成装载岗位、30分钟作业窗和一个名额",dict(ruleVersion=t["ruleVersion"],start=t["startAt"],end=t["endAt"],slot=t["slots"][0]["slotId"]))
        cand=self.candidates("BASE")
        check([c["personId"] for c in cand if c["eligible"]]==["P01","P02"] and not next(c for c in cand if c["personId"]=="P03")["eligible"],"Eligibility and idle ordering")
        self.record("FR-03","两名在岗适格人员按空闲时长排序，缺少岗位资格的P03排除",cand)
        route="assignments/confirm"; cmd=self.payload("BASE","P01"); key=uuid.uuid4().hex
        expect(self.api(route,cmd,"viewer"),(403,))
        receipt=expect(self.api(route,cmd,key=key))
        repeated=expect(self.api(route,cmd,key=key))
        check(repeated["decisionId"]==receipt["decisionId"] and len(self.history("BASE"))==1,"Idempotency/history")
        self.decisions["original"]=receipt
        before=self.snapshot("BASE")
        check(before["slot"]["personId"]=="P01" and before["assigned"]==1 and before["missing"]==0,"Immediate effect")
        self.record("FR-07","调度员确认后立即生效，无需保障人员本人另行操作",before["slot"])
        self.send("LATE","09:20","A02"); gap=self.wait("LATE")
        rejected=expect(self.api(route,self.payload("LATE","P01")),(422,))
        after=self.snapshot("BASE")
        check("5" in str(rejected) and after==before and self.detail("LATE")["missing"]==1,"Failed insert altered original assignment or wrong reason")
        self.send("EDGE","09:15","A02"); self.wait("EDGE")
        accepted=expect(self.api(route,self.payload("EDGE","P01")))
        check(self.snapshot("BASE")==before and self.detail("EDGE")["assigned"]==1,"Boundary insertion changed original")
        self.record("FR-04","09:20插单晚到5分钟拒绝；09:15插单恰好到位成功；前后逐字段比对原分工",dict(before=before,afterRejected=after,afterAccepted=self.snapshot("BASE"),rejection=rejected,edge=accepted))
        self.send("FLEX","13:00","A01");self.wait("FLEX")
        race=[self.payload("FLEX",p) for p in ("P01","P02")]
        with ThreadPoolExecutor(max_workers=2) as pool:
            results=list(pool.map(lambda c:self.api(route,c),race))
        check(sorted(x[0] for x in results)==[200,409],"Concurrent confirmation must have one winner")
        prior=self.detail("FLEX")["slots"][0]["personId"]
        other="P02" if prior=="P01" else "P01"
        change=expect(self.api(route,self.payload("FLEX",other)))
        check(len(self.history("FLEX"))==2 and self.detail("FLEX")["assigned"]==1 and self.detail("FLEX")["slots"][0]["personId"]==other,"Replacement history/current allocation")
        self.record("FR-05","只读账号拒绝、重复确认回原回执、并发定派单胜、换派留旧人",dict(race=[x[0] for x in results],old=prior,new=other,replacement=change))
        slot=gap["slots"][0]["slotId"]
        follow=expect(self.api("gaps/followup",dict(slotId=slot,owner="dispatcher",dueAt=DAY+"T09:10:00Z",reason="续查空缺")))
        got=self.detail("LATE")["slots"][0]
        check(got["owner"]=="dispatcher" and got["dueAt"].endswith("09:10:00Z"),"Gap responsibility")
        self.record("FR-06","岗位应派、已派和缺额并列，缺额可落实跟办人与复查时刻",dict(slot=slot,dueAt=got["dueAt"],owner=follow["owner"]))
        self.send("FLEX","13:15","A01",2); changed=self.wait("FLEX",2)
        check(changed["slots"][0]["decisionId"]==change["decisionId"] and changed["startAt"].endswith("13:15:00Z") and self.snapshot("BASE")==before,"Retime must keep feasible assignments")
        self.record("FR-08","改时后仍可行的分工沿用，其他航班的确认记录不变",dict(revision=2,start=changed["startAt"],decision=change["decisionId"]))
        self.send("FLEX","13:15","A03",3); shifted=self.wait("FLEX",3)
        check(shifted["stand"]=="A03" and shifted["slots"][0]["decisionId"]==change["decisionId"] and shifted["assigned"]==1,"Stand change")
        self.record("FR-09","已确认任务换机位后复核到位条件，记录新位置",dict(stand=shifted["stand"],revision=shifted["flightRevision"],assigned=shifted["assigned"]))
        absent=dict(personId=other,startAt=DAY+"T13:00:00Z",endAt=DAY+"T14:00:00Z",available=False,reason="临时离岗")
        expect(self.api("availability",absent))
        check(self.detail("FLEX")["missing"]==1 and not next(c for c in self.candidates("FLEX") if c["personId"]==other)["eligible"],"Absent worker still assigned")
        expect(self.api("availability",{**absent,"available":True,"reason":"核实返岗"}))
        check(self.detail("FLEX")["assigned"]==0 and next(c for c in self.candidates("FLEX") if c["personId"]==other)["eligible"],"Return must only restore eligibility")
        self.record("FR-10","缺勤释放受影响名额；返岗只恢复候选资格，当前分工仍待确认",dict(person=other,missing=self.detail("FLEX")["missing"]))
        self.send("EDGE","09:15","A02",2,"CANCELLED"); cancelled=self.wait("EDGE",2)
        check(cancelled["status"]=="CANCELLED" and cancelled["assigned"]==0 and any(h["action"]=="CANCEL" for h in self.history("EDGE")) and self.snapshot("BASE")==before,"Cancellation must release own slot and preserve history")
        self.record("FR-11","撤销航班释放其名额并保留确认、撤销记录",dict(slot=cancelled["slots"][0]["slotId"],actions=[h["action"] for h in self.history("EDGE")]))
        expect(self.api("handover/offer",dict(slotId=slot,toOperator="relief",reason="待派缺额交班")))
        check(self.detail("LATE")["slots"][0]["owner"]=="dispatcher","Offer alone transferred responsibility")
        expect(self.api("handover/accept",dict(slotId=slot,reason="本人接收")),(403,))
        expect(self.api("handover/accept",dict(slotId=slot,reason="接班确认"),"relief"))
        check(self.detail("LATE")["slots"][0]["owner"]=="relief","Transfer not applied")
        self.record("FR-12","缺额移交申请后仍由原调度员负责，接班调度员确认才转移",dict(slot=slot,fromOperator="dispatcher",toOperator="relief"))
        total=ledger()
        expected={"required":3,"assigned":1,"missing":2}
        check(all(total[k]==v for k,v in expected.items()) and len(total["byRole"])==1,"Shift totals disagree with independently enumerated active tasks")
        self.record("FR-13","按班清点四项作业：一项撤销，三项有效，应派3、已派1、缺2",dict(expected=expected,actual=total))
        check(len(self.rows)==13,"Incomplete acceptance mapping")

if __name__=="__main__":
    p=argparse.ArgumentParser()
    p.add_argument("--env-file",type=Path)
    p.add_argument("--web",default=os.getenv("WEB_URL","http://127.0.0.1:8080"))
    p.add_argument("--ingest",default=os.getenv("INTAKE_URL","http://127.0.0.1:8081"))
    p.add_argument("--report",type=Path,default=Path("verification-output/acceptance.json"))
    suite=Suite(p.parse_args())
    try:
        suite.run()
    except Exception as err:
        suite.rows.append(dict(result="FAILED",error=str(err)))
        suite.save()
        raise
    print(suite.report)
