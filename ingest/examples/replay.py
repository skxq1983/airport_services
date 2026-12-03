"""Exercise the simulation ingress against a running instance; prints per-case evidence."""
import argparse
import json
import os
import urllib.error
import urllib.request
import uuid
import xml.etree.ElementTree as ET


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", default="http://127.0.0.1:8081")
    parser.add_argument("--airport", default="SIM")
    args = parser.parse_args()
    token = os.environ["INTAKE_TOKEN"]
    base = uuid.uuid4().hex[:12]
    leg = "ING-" + base
    namespace = "urn:airport:acdm:simulation:1"
    steps = []

    def message(seq, name, fields, mode="PATCH"):
        root = ET.Element("FlightDynamic", xmlns=namespace, messageId=base + "-" + name,
                          flightId=leg, sourceVersion=str(seq), mode=mode)
        for key, val in fields.items():
            ET.SubElement(root, key).text = val
        return ET.tostring(root, encoding="utf-8", xml_declaration=True)

    def submit(name, data, expected_status, expected_state, expected_revision=None):
        req = urllib.request.Request(args.url.rstrip("/") + "/api/v1/acdm", data=data,
                                     headers={"Content-Type":"application/xml", "Authorization":"Bearer " + token})
        try:
            response = urllib.request.urlopen(req, timeout=15)
        except urllib.error.HTTPError as exc:
            response = exc
        with response:
            payload = json.load(response)
            actual_state = payload.get("disposition", payload.get("error"))
            if response.status != expected_status or actual_state != expected_state:
                raise AssertionError((name, response.status, payload))
            if expected_revision is not None and payload.get("legRevision") != expected_revision:
                raise AssertionError((name, "wrong revision", payload))
            steps.append(dict(name=name, status=response.status, result=payload))
            return payload

    original = message(1, "base", dict(Airport=args.airport, FlightNo="MU7111", Direction="DEP",
                       OperationDate="2026-12-03", Stand="A01", ScheduledAt="2026-12-03T09:00:00Z",
                       Status="SCHEDULED"), "SNAPSHOT")
    first = submit("initial snapshot", original, 201, "APPLIED", 1)
    duplicate = submit("exact retransmission", original, 200, "APPLIED", 1)
    if not duplicate["duplicate"] or duplicate["eventId"] != first["eventId"]:
        raise AssertionError("duplicate did not reuse the original receipt")
    submit("same message key with changed bytes", original.replace(b"A01", b"B01"), 409, "CONFLICT")
    late = message(3, "third", {"Stand":"A03"})
    submit("delta before predecessor", late, 202, "WAITING")
    submit("missing predecessor", message(2, "second", {"Stand":"A02"}), 201, "APPLIED", 2)
    applied = submit("held delta now committed", late, 200, "APPLIED", 3)
    if not applied["duplicate"]:
        raise AssertionError("the held delta was applied more than once")
    submit("stale event", message(1, "old", {"Status":"CANCELLED"}), 200, "STALE", 3)
    submit("unchanged higher version", message(4, "same", {"Stand":"A03"}), 200, "UNCHANGED", 3)
    submit("unsupported status", message(5, "invalid", {"Status":"UNKNOWN"}), 422, "INVALID_XML")
    submit("cancellation", message(5, "cancel", {"Status":"CANCELLED"}), 201, "APPLIED", 4)
    print(json.dumps({"flightId":leg, "checks":len(steps), "steps":steps}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
