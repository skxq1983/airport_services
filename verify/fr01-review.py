"""Verify phase-one FR-01 on an isolated installation with the SIM seed loaded."""
import argparse
import base64
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import time
from urllib.error import HTTPError
from urllib.parse import quote, urlencode
from urllib.request import Request, urlopen
from uuid import uuid4
from xml.etree.ElementTree import Element, SubElement, tostring


def exchange(url, headers, body=None):
    req = Request(url, data=body, headers=headers)
    try:
        with urlopen(req, timeout=15) as res:
            return res.status, json.load(res)
    except HTTPError as e:
        return e.code, json.loads(e.read())


def require(result, *allowed):
    code, value = result
    if code not in allowed:
        raise AssertionError(f"Expected {allowed}, received HTTP {code}: {value}")
    return value


def run(args):
    env = dict(os.environ)
    if args.env_file:
        for line in args.env_file.read_text(encoding="utf-8-sig").splitlines():
            if line and not line.startswith("#"):
                name, value = line.split("=", 1)
                env.setdefault(name, value)
    flight = "SIM-REVIEW-" + uuid4().hex[:12].upper()
    flight_no = "MU9874"
    creds = (env.get("WEB_USER", "dispatcher") + ":" + env["WEB_PASSWORD"]).encode()
    web_headers = {"Authorization": "Basic " + base64.b64encode(creds).decode(), "X-Requested-With": "dispatch-web"}
    day = "2026-12-04"
    task = flight + ":GROUND"

    def web(path, body=None):
        headers = dict(web_headers)
        if body is not None:
            headers.update({"Content-Type": "application/json", "Idempotency-Key": uuid4().hex})
        return require(exchange(args.web + "/api/v1/" + path, headers,
                                None if body is None else json.dumps(body).encode()), 200)

    def ingest(msg_id, version=1, stand="A01", airport="SIM", status="SCHEDULED",mode="SNAPSHOT"):
        xml = Element("FlightDynamic", xmlns="urn:airport:acdm:simulation:1",
                      messageId=msg_id, flightId=flight, sourceVersion=str(version),mode=mode)
        for k, v in {"Airport":airport, "FlightNo":flight_no, "Direction":"DEP", "OperationDate":day,
                     "Stand":stand, "ScheduledAt":day + "T22:00:00Z", "Status":status}.items():
            SubElement(xml, k).text = v
        return exchange(args.ingest + "/api/v1/acdm",
                        {"Authorization": "Bearer " + env["INTAKE_TOKEN"], "Content-Type": "application/xml"},
                        tostring(xml, encoding="utf-8"))

    def snapshot():
        f = web("flights?" + urlencode({"flightId":flight}))["items"][0]
        t = web("tasks/" + quote(task, safe=""))
        h = web("history?" + urlencode({"taskId":task}))["items"]
        return {"flight":{k:f[k] for k in ("flightId","revision","stand","status")},
                "task":{k:t[k] for k in ("taskId","taskVersion","missing","assigned","flightRevision")},
                "slot":{k:t["slots"][0][k] for k in ("slotId","slotVersion","personId","operatorId","confirmedAt","decisionId")},
                "history":h}

    def issues():
        return web("intake-review?" + urlencode({"flightId":flight}))["items"]

    def access_checks():
        path = args.web + "/api/v1/"
        require(exchange(path+"tasks",{}),401)
        require(exchange(path+"tasks?cursor=invalid",web_headers),409)
        require(exchange(path+"tasks?limit=201",web_headers),400)
        bad_headers={"Authorization":web_headers["Authorization"],"Content-Type":"application/json"}
        require(exchange(path+"assignments/confirm",bad_headers,b"{}"),403)
        results={"anonymousQuery":401,"invalidCursor":409,"excessivePageSize":400,"missingOriginMarker":403}
        if env.get("WEB_VIEWER_PASSWORD"):
            viewer=env.get("WEB_VIEWER_USER","viewer")+":"+env["WEB_VIEWER_PASSWORD"]
            view_headers={**web_headers,"Authorization":"Basic "+base64.b64encode(viewer.encode()).decode()}
            require(exchange(path+"tasks",view_headers),200)
            require(exchange(path+"assignments/confirm",{**view_headers,"Content-Type":"application/json"},b"{}"),403)
            results.update(readOnlyQuery=200,readOnlyMutation=403)
        return results

    permissions=access_checks()
    first = require(ingest(flight+"-INITIAL"), 200, 201)
    for attempt in range(100):
        if web("tasks?" + urlencode({"flightId":flight}))["items"]:
            break
        time.sleep(.25)
    else:
        raise AssertionError("Task not generated after event delivery")
    t = web("tasks/" + quote(task,safe=""))
    slot = t["slots"][0]
    choices = web("tasks/" + quote(task,safe="") + "/candidates?" + urlencode({"slotId":slot["slotId"]}))["items"]
    person = next(c["personId"] for c in choices if c["eligible"])
    web("assignments/confirm", {"taskId":task, "slotId":slot["slotId"], "personId":person,
                                "expectedTaskVersion":t["taskVersion"], "expectedSlotVersion":slot["slotVersion"],
                                "reason":"待辨认报文保护回归"})
    before = snapshot()
    assert before["task"]["assigned"] == 1 and len(before["history"]) == 1 and not issues()
    conflict = require(ingest(flight+"-CONFLICT",stand="A02"),409)
    assert conflict["disposition"] == "CONFLICT"
    ambiguous = issues()
    assert len(ambiguous)==1 and ambiguous[0]["disposition"]=="CONFLICT" and ambiguous[0]["verifyFields"]
    assert set(ambiguous[0]) == {"issueId","flightId","flightNo","sourceVersion","currentSourceVersion",
                                  "disposition","receivedAt","reason","verifyFields"}
    after = snapshot()
    assert before == after, "A disputed revision changed a confirmed assignment, flight or audit trail"
    # Even a validly-formed message from another airport claiming this identifier stays outside the site list.
    invalid_owner = require(ingest(flight+"-FOREIGN",airport="XQA",stand="A03"),409)
    assert invalid_owner["disposition"]=="CONFLICT" and issues()==ambiguous and snapshot()==before
    waiting=require(ingest(flight+"-GAP",version=3,stand="A03",mode="PATCH"),202)
    unresolved=issues()
    assert waiting["disposition"]=="WAITING" and sorted(i["disposition"] for i in unresolved)==["CONFLICT","WAITING"]
    assert before==snapshot(), "An unsequenced update changed the assignment"
    cleanup = require(ingest(flight+"-CANCEL",version=4,status="CANCELLED"),200,201)
    report = {"case":"FR-01 / 已确认分工收到含糊报文及外站冲突","result":"PASS",
              "runAt":datetime.now(timezone.utc).isoformat(),"originalReceipt":first,"before":before,
              "sameStationConflict":conflict,"visibleReview":ambiguous,"after":after,
              "foreignStationConflict":invalid_owner,"visibleCountAfterForeignConflict":len(ambiguous),
              "unsequencedReceipt":waiting,"visibleBeforeCleanup":unresolved,
              "cleanupReceipt":cleanup,"accessChecks":permissions}
    args.report.parent.mkdir(parents=True,exist_ok=True)
    args.report.write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding="utf-8")
    print("PASS", flight, "same decision",before["slot"]["decisionId"])


if __name__ == "__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--env-file",type=Path)
    parser.add_argument("--web",default="http://127.0.0.1:8080")
    parser.add_argument("--ingest",default="http://127.0.0.1:8081")
    parser.add_argument("--report",type=Path,default=Path("verification-output/fr01-review.json"))
    run(parser.parse_args())
