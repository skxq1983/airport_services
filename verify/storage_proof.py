"""Cross-check accepted Web and ingest events independently against six durable MySQL tables."""
import argparse
import json
import os
import re
import subprocess
from pathlib import Path

def inspect(source, run_sql):
    report=json.loads(source.read_text(encoding="utf-8"))
    tag=report["run"]
    if not re.fullmatch("[0-9A-F]{7}",tag) or any(r["result"] not in ("PASS","BOUNDARY_PASS") for r in report["checks"]):
        raise ValueError("Requires a passed acceptance run")
    events=run_sql("""SELECT ev.event_id,ev.flight_id,ev.revision,o.state,ib.event_id,t.task_id
        FROM flight_event ev JOIN outbox o ON ev.event_id=o.event_id
        LEFT JOIN engine_inbox ib ON ib.event_id=ev.event_id
        LEFT JOIN task t ON t.flight_id=ev.flight_id WHERE ev.flight_id LIKE 'SIM-"""+tag+"""-%'
        ORDER BY ev.flight_id,ev.revision""")
    received={r["receipt"]["eventId"] for r in report["ingress"]}
    if {row[0] for row in events}!=received or any(r[3]!="PUBLISHED" or r[4]!=r[0] or r[5]=="NULL" for r in events):
        raise AssertionError(f"Published/consumed/generated rows do not match ingest receipts: {events}")
    original=report["decisions"]["original"]
    rows=run_sql("SELECT slot_id,person_id,decision_id,operator_id FROM assignment WHERE slot_id='"+original["slotId"]+"'")
    if rows!=[[original["slotId"],original["personId"],original["decisionId"],"dispatcher"]]:
        raise AssertionError("Unexpected persisted original assignment")
    return {"run":tag,"events":[dict(zip(["eventId","flightId","legRevision","outbox","consumedEventId","taskId"],r)) for r in events],"originalAssignment":rows[0]}

if __name__=="__main__":
    p=argparse.ArgumentParser()
    p.add_argument("--input",type=Path,default=Path("verification-output/acceptance.json"))
    p.add_argument("--out",type=Path,default=Path("verification-output/mysql.json"))
    p.add_argument("--mysql",help="Local mysql executable. MYSQL_PWD is read from the environment.")
    p.add_argument("--port",type=int,default=3306)
    p.add_argument("--database",default="airport")
    a=p.parse_args()
    def run(sql):
        args=([a.mysql,"--no-defaults","--protocol=tcp","-h127.0.0.1","-P"+str(a.port),"-uroot",a.database,"-BN"] if a.mysql else
              ["docker","compose","exec","-T","mysql","sh","-c",'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql -uroot -BN airport'])
        out=subprocess.check_output(args,input=sql+"\n",text=True,encoding="utf-8")
        return [line.split("\t") for line in out.splitlines()]
    evidence=inspect(a.input,run)
    a.out.parent.mkdir(parents=True,exist_ok=True)
    a.out.write_text(json.dumps(evidence,indent=2,ensure_ascii=False),encoding="utf-8")
    print(f"Verified {len(evidence['events'])} events from MySQL and the original dispatcher decision.")
