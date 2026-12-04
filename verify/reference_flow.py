"""Run against an isolated demo installation, after the 13-item acceptance simulation."""
import argparse
import json
import uuid
from pathlib import Path
from acceptance import Suite, expect

def run(args):
    suite=Suite(args)
    mark=uuid.uuid4().hex[:8].upper()
    reports=expect(suite.api("readiness"))
    checked=[]
    for item in reports:
        data=expect(suite.api("readiness/"+item["id"]+"?from=2026-12-03&through=2026-12-04"))
        assert data["columns"] and all(len(row)==len(data["columns"]) for row in data["rows"])
        checked.append({"id":item["id"],"rows":len(data["rows"])})
    assert len(checked)==30
    expect(suite.api("readiness",who="viewer"),(403,))
    expect(suite.api("readiness/13-rule-capacity?from=2026-12-01&through=2027-01-31"),(400,))
    schemas=expect(suite.api("reference/catalog"))
    assert len(schemas)==10
    expect(suite.api("reference/catalog",who="relief"),(403,))

    def pre(kind,csv,status=(200,)):
        return expect(suite.api("reference/preview",{"type":kind,"csv":csv}),status)

    def commit(kind,csv,preview,key=None,status=(200,)):
        return expect(suite.api("reference/commit",{"type":kind,"csv":csv,"preview":preview},key=key),status)

    person="QA"+mark
    csv="person_id,person_name\r\n"+person+',\"模拟,保障员\"\r\n'
    planned=pre("PEOPLE",csv)
    repeat=pre("PEOPLE",csv)
    assert planned["inserted"]==1 and repeat["inserted"]==1 and not repeat["committed"]
    key=uuid.uuid4().hex
    saved=commit("PEOPLE",csv,planned["preview"],key)
    assert saved["committed"] and saved==commit("PEOPLE",csv,planned["preview"],key)
    assert pre("PEOPLE",csv)["identical"]==1
    pre("PEOPLE",csv.replace("保障员","其他"),(422,400,409))
    pre("PEOPLE",csv+person+",重复键",(422,400))
    pre("PEOPLE","person_id,person_name\n"+person+',\"未闭合',(422,400))
    pre("ROSTER","person_id,start_at,end_at,start_stand\n"+person+",2026-12-03T20:00:00Z,2026-12-03T08:00:00Z,A01",(422,400))
    pre("QUALIFICATIONS","person_id,role_id,valid_from,valid_until\nUNKNOWN"+mark+",LOAD,2026-01-01T00:00:00Z,2027-01-01T00:00:00Z",(422,400))
    base="direction,template_id,version_no,valid_from,valid_until,published_at,start_offset,duration_min,arrive_offset,role_id,capacity,predecessor\n"
    row=lambda name,previous:"DEP,"+name+",1,2027-01-01T00:00:00Z,2028-01-01T00:00:00Z,2026-01-01T00:00:00Z,0,10,0,LOAD,1,"+previous
    pre("TEMPLATES",base+row("A"+mark,"B"+mark)+"\n"+row("B"+mark,"A"+mark),(422,400))
    second=csv.replace(person,person+"X")
    stale=pre("PEOPLE",second)
    other=csv.replace(person,person+"Y")
    commit("PEOPLE",other,pre("PEOPLE",other)["preview"])
    commit("PEOPLE",second,stale["preview"],status=(409,))
    assert pre("PEOPLE",second)["inserted"]==1
    replacement=csv.replace('模拟,保障员','模拟,值班员')
    change=dict(type="PEOPLE",csv=replacement,mode="CORRECT",reason="名册姓名勘误")
    view=expect(suite.api("reference/preview",change))
    assert view["updated"]==1 and view["rows"][0]["changes"][0]["before"]=="模拟,保障员"
    assert pre("PEOPLE",csv)["identical"]==1
    change["preview"]=view["preview"]
    change_key=uuid.uuid4().hex
    updated=expect(suite.api("reference/commit",change,key=change_key))
    lookup=expect(suite.api("reference/receipts/"+change_key))
    assert lookup["result"]==updated and pre("PEOPLE",replacement)["identical"]==1
    expect(suite.api("reference/receipts/"+change_key,who="relief"),(403,))
    proof={"reports":checked,"schemas":[s["id"] for s in schemas],"importReceipt":saved,
           "verified":["preview rolls back","repeat commit","no overwrite","csv errors","foreign key","interval order",
                       "rule cycle","stale preview","viewer forbidden","steward scope","date bound","controlled correction","read back receipt"]}
    args.report.write_text(json.dumps(proof,ensure_ascii=False,indent=2),encoding="utf-8")

if __name__=="__main__":
    p=argparse.ArgumentParser()
    p.add_argument("--web",default="http://127.0.0.1:8080")
    p.add_argument("--ingest",default="http://127.0.0.1:8081")
    p.add_argument("--env-file",type=Path,required=True)
    p.add_argument("--report",type=Path,default=Path("evidence/reference-flow.json"))
    run(p.parse_args())
