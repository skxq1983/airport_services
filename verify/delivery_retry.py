"""Two-step failed-delivery drill for a disposable deployment with maintenance access enabled."""
import argparse
import base64
import hashlib
import json
import os
import time
import uuid
from pathlib import Path
from urllib.parse import urlencode
from acceptance import expect,request

def run(args):
    env={**dict(line.split('=',1) for line in args.env_file.read_text('utf-8-sig').splitlines() if '=' in line),**os.environ}
    endpoint=args.ingest.rstrip('/')+'/api/v1/acdm'
    admin={'Authorization':'Bearer '+env['INTAKE_OPS_TOKEN'],'Content-Type':'application/json'}
    sender={'Authorization':'Bearer '+env['INTAKE_TOKEN'],'Content-Type':'application/xml'}
    if args.stage=='hold':
        flight='SIM-RCV-'+uuid.uuid4().hex[:12].upper()
        mid='M-'+flight
        xml=('<FlightDynamic xmlns="urn:airport:acdm:simulation:1" messageId="'+mid+'" flightId="'+flight+'" sourceVersion="1">'
            '<Airport>SIM</Airport><FlightNo>MU9121</FlightNo><Direction>DEP</Direction>'
            '<OperationDate>2026-12-04</OperationDate><Stand>A01</Stand><ScheduledAt>2026-12-04T22:30:00Z</ScheduledAt>'
            '<Status>SCHEDULED</Status></FlightDynamic>').encode()
        first=expect(request(endpoint,xml,sender),(201,))
        deadline=time.monotonic()+75
        found=None
        while time.monotonic()<deadline and not found:
            rows=expect(request(endpoint+'/operations/events?'+urlencode(dict(state='HELD',flightId=flight)),headers=admin))
            found=next((r for r in rows if r['event']==first['eventId']),None)
            if not found:time.sleep(.4)
        assert found and found['attempts']>=1,'no held event; use isolated disabled broker and a positive attempt cap'
        data={'flight':flight,'message':mid,'sha256':hashlib.sha256(xml).hexdigest(),'held':found}
    else:
        data=json.loads(args.report.read_text(encoding='utf8'))
        event=data['held']['event']
        path=endpoint+'/operations/events/'+event+'/retry'
        key=uuid.uuid4().hex
        headers={**admin,'Idempotency-Key':key}
        body=dict(state='HELD',attempts=data['held']['attempts'],reason='模拟消息代理恢复，按原事件重试')
        expect(request(path,json.dumps({**body,'attempts':9999}).encode(),headers),(409,))
        expect(request(path,json.dumps(body).encode(),{**sender,'Content-Type':'application/json','Idempotency-Key':key}),(401,))
        encoded=json.dumps(body).encode()
        result=expect(request(path,encoded,headers))
        assert result==expect(request(path,encoded,headers))
        expect(request(path,json.dumps({**body,'reason':'另一个原因'}).encode(),headers),(409,))
        keys=json.dumps({'messages':[{'messageId':data['message'],'sha256':data['sha256']}]}).encode()
        lookup={**sender,'Content-Type':'application/json'}
        deadline=time.monotonic()+60
        while time.monotonic()<deadline:
            progress=expect(request(endpoint+'/receipts',keys,lookup))['messages'][0]
            if progress['consumedAt']:break
            time.sleep(.4)
        assert progress['consumedAt'] and progress['eventId']==event and progress['legRevision']==1
        data.update(retry=result,completed=progress)
    args.report.parent.mkdir(exist_ok=True,parents=True)
    args.report.write_text(json.dumps(data,ensure_ascii=False,indent=2),encoding='utf8')
    print(args.stage,'passed')

if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('stage',choices=['hold','recover'])
    p.add_argument('--env-file',type=Path,required=True)
    p.add_argument('--ingest',default='http://127.0.0.1:8081')
    p.add_argument('--report',type=Path,default=Path('verification-output/delivery-retry.json'))
    run(p.parse_args())
