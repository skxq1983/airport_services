"""Black-box regression for the second demo day. Run once on a fresh SIM installation."""
import argparse
import hashlib
import io
import json
import time
import uuid
import zipfile
from pathlib import Path
from urllib.parse import quote, urlencode
import acceptance as a

def archive(files):
    buf=io.BytesIO()
    with zipfile.ZipFile(buf,'w',zipfile.ZIP_DEFLATED) as z:
        for name,content in files.items():z.writestr(name,content)
    return buf.getvalue()

def run(args):
    a.DAY='2026-12-04'
    s=a.Suite(args)
    records=[]
    def result(case,**details):records.append(dict(case=case,**details))
    route='assignments/confirm'
    read=lambda path:a.expect(s.api(path))
    def preview(kind,content,status=(200,)):
        return a.expect(s.api('reference/preview',dict(type=kind,csv=content)),status)
    s.send('LOCK','17:00','A01')
    s.wait('LOCK')
    a.expect(s.api(route,s.payload('LOCK','P01')))
    before=s.snapshot('LOCK')
    s.send('INSERT','16:12','A02')
    s.wait('INSERT')
    candidate=lambda:next(p for p in s.candidates('INSERT') if p['personId']=='P01')
    assert candidate()['eligible'],candidate()
    control='from_stand,to_stand,starts_at,ends_at,minutes_needed,notice\nA02,A01,2026-12-04T16:45:00Z,2026-12-04T17:01:00Z,,模拟短时封闭'
    proof=preview('NOTICES',control)
    a.expect(s.api('reference/commit',dict(type='NOTICES',csv=control,preview=proof['preview'])))
    after=candidate()
    assert not after['eligible'] and after['journeys'][-1]['condition']=='模拟短时封闭',after
    a.expect(s.api(route,s.payload('INSERT','P01')),(409,422))
    assert before==s.snapshot('LOCK')
    result('通行途中开始封闭，插单回绝且后项决定与历史不变',original=before['slot'],legs=after['journeys'])
    preview('STANDS','person_id,role_id,stand\nP01,LOAD,A03',(409,))
    assert before==s.snapshot('LOCK')
    result('会使原有效分工失效的专项授权整批回滚')

    freeze=lambda reason:a.expect(s.api('ledger/close',dict(shiftId=a.DAY,reason=reason)))['snapshotId']
    baseline=freeze('试排前留存')
    compare=lambda start,end='':read('ledger/compare?'+urlencode(dict(shiftId=a.DAY,**{'from':start,'to':end})))
    plan=read('shift-preview?shiftId='+a.DAY)
    assert s.snapshot('LOCK')==before and s.detail('INSERT')['assigned']==0
    item=next(x for x in plan['proposals'] if x['seat']['taskId']==s.detail('INSERT')['taskId'])
    assert item['person']['personId']=='P02'
    nochange=compare(baseline)
    assert nochange['changed']==0 and nochange['unchanged']>=2,nochange
    result('联合试排推荐替代人选且不占名额',plan=plan)
    a.expect(s.api(route,s.payload('INSERT','P02')))
    nextid=freeze('确认新名额后留存')
    diff=compare(baseline,nextid)
    assert diff['counts']['FILLED']==1 and diff['after']['assigned']==diff['before']['assigned']+1
    assert compare(nextid)['changed']==0
    result('两份班末清点可定位一条补派，保存后与当前逐名额一致',difference=diff)
    day=read('crew-day?day='+a.DAY)
    p=next(person for person in day['people'] if person['id']=='P01')
    assert p['bookedMinutes']==30 and p['doubleBookedMinutes']==0 and len(day['periods'])==48
    assert next(bucket for bucket in day['periods'] if bucket['from'].endswith('T17:00:00'))['assigned']==1
    a.expect(s.api('crew-day?day='+a.DAY,who='viewer'),(403,))
    result('人员日历按半开区间核算占用和半小时快照',bookedMinutes=p['bookedMinutes'])

    endpoint=s.ingest+'/api/v1/acdm'
    headers={'Content-Type':'application/zip','Authorization':'Bearer '+s.env['INTAKE_TOKEN']}
    flight=s.leg('BATCH')
    mid='M-'+s.tag
    xml=('<FlightDynamic xmlns="urn:airport:acdm:simulation:1" messageId="'+mid+'" flightId="'+flight+'" sourceVersion="1">'
         '<Airport>SIM</Airport><FlightNo>CA6501</FlightNo><Direction>ARR</Direction>'
         '<OperationDate>'+a.DAY+'</OperationDate><Stand>A01</Stand><ScheduledAt>'+a.DAY+'T20:00:00Z</ScheduledAt>'
         '<Status>SCHEDULED</Status></FlightDynamic>').encode()
    clean=archive({'flight.xml':xml})
    batch=lambda content,mode:a.request(endpoint+'/batch?mode='+mode,content,headers)
    assert a.expect(batch(clean,'preview'))['totals']=={'PARSED':1}
    assert a.expect(batch(archive({'ok.xml':xml,'invalid.xml':b'<invalid/>'}),'submit'),(422,))['totals']=={'INVALID':1,'HELD':1}
    assert not read('flights?flightId='+flight)['items']
    a.expect(batch(clean[:-12],'submit'),(400,))
    received=a.expect(batch(clean,'submit'))
    duplicated=a.expect(batch(clean,'submit'))
    assert duplicated['lines'][0]['duplicate'] and duplicated['lines'][0]['eventId']==received['lines'][0]['eventId']
    s.wait('BATCH')
    assert len(read('tasks?flightId='+flight)['items'])==1
    trace=read('flight-trace/'+quote(flight,safe=''))
    item=trace['steps'][0]['item']
    assert item['published'] and item['consumed'] and item['event']==received['lines'][0]['eventId']
    keys=lambda hash:json.dumps({'messages':[{'messageId':mid,'sha256':hash}]}).encode()
    reqheaders={**headers,'Content-Type':'application/json'}
    known=a.expect(a.request(endpoint+'/receipts',keys(hashlib.sha256(xml).hexdigest()),reqheaders))
    unknown=a.expect(a.request(endpoint+'/receipts',keys('0'*64),reqheaders))
    assert known['messages'][0]['consumedAt'] and unknown['messages'][0]['disposition']=='UNKNOWN'
    assert unknown['messages'][0]['flightId'] is None
    result('压缩报文预检、整批解析失败、重复提交、来源回执与消费记录可对账',trace=trace,receipt=known)
    evidence=read('tasks/'+quote(s.detail('INSERT')['taskId'],safe='')+'/evidence?'+urlencode(
        dict(slotId=s.detail('INSERT')['slots'][0]['slotId'],person='P01',compare='P02')))
    assert len(evidence['people'])==2 and evidence['people'][0]['eligible'] is False
    assert evidence['people'][1]['eligible'] is True and evidence['people'][1]['duty']
    result('并列候选解释与实时判定一致',people=[p['person'] for p in evidence['people']])
    viewed=read('delivery-board?'+urlencode(dict(day=item['received'][:10],flightId=flight)))
    assert viewed['seen']==viewed['consumed']==1 and len(viewed['hours'])==24
    result('接入值守可按航段核对统计与时效',timing=viewed['toConsumption'])
    s.send('GAP2','20:55','A02');s.wait('GAP2')
    slots=[s.detail(name)['slots'][0]['slotId'] for name in ('GAP2','BATCH')]
    for slot in slots:
        a.expect(s.api('gaps/followup',dict(slotId=slot,owner='dispatcher',
            dueAt=a.DAY+'T20:30:00Z',reason='交班测试')))
    register=lambda:read('handover/register?shiftId='+a.DAY)
    def batch_action(action,who,ids,version,status=(200,),key=None):
        cmd=dict(shiftId=a.DAY,expectedVersion=version,slots=ids,action=action,reason='交班核实')
        if action=='OFFER':cmd['toOperator']='relief'
        return a.expect(s.api('handover/batch',cmd,who,key=key),status)
    old=register()
    batch_action('OFFER','dispatcher',[slots[0],s.detail('LOCK')['slots'][0]['slotId']],old['version'],(409,))
    assert not any(r['offeredTo'] for r in register()['items'] if r['slot'] in slots)
    offered=batch_action('OFFER','dispatcher',slots,old['version'])
    assert all(r['owner']=='dispatcher' for r in offered['items'])
    batch_action('ACCEPT','relief',slots,old['version'],(409,))
    batch_action('WITHDRAW','dispatcher',slots,register()['version'])
    batch_action('OFFER','dispatcher',slots,register()['version'])
    v=register()['version'];key=uuid.uuid4().hex
    accepted=batch_action('ACCEPT','relief',slots,v,key=key)
    assert accepted==batch_action('ACCEPT','relief',slots,v,key=key)
    assert all(r['owner']=='relief' and r['offeredTo'] is None for r in register()['items'] if r['slot'] in slots)
    result('多名额交接整批回滚、原责任保护、撤回与本人幂等接班',receipt=accepted)
    args.report.write_text(json.dumps({'run':s.tag,'checks':records},ensure_ascii=False,indent=2),encoding='utf8')
    print('Passed',len(records),'scenarios')

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--web',default='http://127.0.0.1:8080')
    parser.add_argument('--ingest',default='http://127.0.0.1:8081')
    parser.add_argument('--env-file',type=Path,required=True)
    parser.add_argument('--report',type=Path,default=Path('evidence/shift-workbench.json'))
    run(parser.parse_args())
