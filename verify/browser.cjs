// Run against the demonstration installation. Node 22.13+ and Edge/Chrome are sufficient.
'use strict';
const fs = require('node:fs/promises');
const {existsSync} = require('node:fs');
const {spawn} = require('node:child_process');
const {tmpdir} = require('node:os');
const path = require('node:path');
const {parseArgs, parseEnv} = require('node:util');
const {randomUUID} = require('node:crypto');
const {once} = require('node:events');
const {setTimeout: delay} = require('node:timers/promises');
const {values} = parseArgs({options:{
    'env-file':{type:'string'}, out:{type:'string'}, browser:{type:'string'}, 'review-flight':{type:'string'}
}});
const flightNo='MU8930', flightId='BROWSER';
const xml='<FlightDynamic xmlns="urn:airport:acdm:simulation:1" messageId="BROWSER-001" flightId="BROWSER" sourceVersion="1"><Airport>SIM</Airport><FlightNo>MU8930</FlightNo><Direction>DEP</Direction><OperationDate>2026-12-03</OperationDate><Stand>A01</Stand><ScheduledAt>2026-12-03T18:30:00Z</ScheduledAt><Status>SCHEDULED</Status></FlightDynamic>';
const steps=[];
let stage='初始化', instrument, child, profile;

async function until(fn,label,timeout=20000) {
    const end=Date.now()+timeout;
    while(Date.now()<end) {
        const result=await fn();
        if(result) return result;
        await delay(200);
    }
    throw Error('等待超时 · '+label);
}
function passed(name, evidence={}) {
    steps.push({name,at:new Date().toISOString(),...evidence});
}
function required(env,key) {
    if(!env[key]) throw Error('需要环境变量 '+key);
    return env[key];
}
function browserExecutable(env) {
    const options=[values.browser, env.BROWSER_EXECUTABLE,
        path.join(env['ProgramFiles(x86)']||'', 'Microsoft/Edge/Application/msedge.exe'),
        path.join(env.ProgramFiles||'', 'Google/Chrome/Application/chrome.exe'),
        '/usr/bin/google-chrome','/usr/bin/chromium','/usr/bin/chromium-browser',
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];
    const exe=options.find(item=>item&&existsSync(item));
    if(!exe) throw Error('请用 --browser 指定 Edge 或 Chromium 浏览器');
    return exe;
}

class Cdp {
    constructor(ws) {
        this.ws=ws; this.pending=new Map(); this.id=0;
        ws.addEventListener('message',event=>{
            const part=JSON.parse(event.data), p=this.pending.get(part.id);
            if(!p) return;
            this.pending.delete(part.id);clearTimeout(p.timer);
            if(part.error) p.reject(Error(p.method+' 请求失败 · '+part.error.message));
            else p.resolve(part.result);
        });
        ws.addEventListener('close',()=>{
            for(const p of this.pending.values()) {clearTimeout(p.timer);p.reject(Error('浏览器已断开'));}
            this.pending.clear();
        });
    }
    call(method,params={}) {
        const id=++this.id;
        return new Promise((resolve,reject)=>{
            const timer=setTimeout(()=>{this.pending.delete(id);reject(Error(method+' 超时'));},10000);
            this.pending.set(id,{method,timer,resolve,reject});
            this.ws.send(JSON.stringify({id,method,params}));
        });
    }
    async eval(fn,...args) {
        const expression='('+fn.toString()+')('+args.map(x=>JSON.stringify(x)).join(',')+')';
        const result=await this.call('Runtime.evaluate',{expression,returnByValue:true});
        if(result.exceptionDetails) throw Error('页面控件访问失败 · '+stage);
        return result.result.value;
    }
    async click(selector, text=null) {
        const pos=await until(()=>this.eval((sel,caption)=>{
            const items=[...document.querySelectorAll(sel)];
            const elem=items.find(e=>(caption===null||e.textContent.trim()===caption)&&!e.disabled&&e.offsetWidth);
            if(!elem)return false;
            elem.scrollIntoView({block:'center'});const box=elem.getBoundingClientRect();
            return {x:box.left+box.width/2,y:box.top+box.height/2};
        },selector,text),'可点击 '+selector);
        await this.call('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...pos});
        await this.call('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...pos});
    }
    async type(selector, text) {
        await this.click(selector);
        await this.call('Input.insertText',{text});
    }
    async select(selector,value) {
        const ok=await this.eval((sel,val)=>{
            const el=document.querySelector(sel);
            if(!el||![...el.options].some(o=>o.value===val))return false;
            el.value=val; el.dispatchEvent(new Event('change',{bubbles:true}));return true;
        },selector,value);
        if(!ok)throw Error('指定选项不可用');
    }
}

async function launch(env) {
    profile=await fs.mkdtemp(path.join(tmpdir(),'airport-browser-e2e-'));
    child=spawn(browserExecutable(env),['--headless=new','--disable-gpu','--disable-background-networking',
        '--no-first-run','--no-default-browser-check','--remote-debugging-port=0','--remote-debugging-address=127.0.0.1',
        '--user-data-dir='+profile,'--window-size=1440,960','about:blank'],{stdio:'ignore',windowsHide:true});
    let startupFailure;
    child.on('error',ex=>{startupFailure=ex;});
    const port=await until(async()=>{
        if(startupFailure||child.exitCode!==null)throw Error('无法启动独立浏览器');
        try{return (await fs.readFile(path.join(profile,'DevToolsActivePort'),'utf8')).split(/\r?\n/)[0];}
        catch(e){if(e.code==='ENOENT')return false;throw e;}
    },'独立浏览器调试端口');
    const tabs=await (await fetch('http://127.0.0.1:'+Number(port)+'/json/list')).json();
    const target=tabs.find(t=>t.type==='page');
    if(!target)throw Error('找不到新建调度页面');
    const ws=new WebSocket(target.webSocketDebuggerUrl);
    await once(ws,'open'); instrument=new Cdp(ws);
    await instrument.call('Page.enable');
    return instrument;
}

async function locateRow(browser, kind, expectedText, refresh, timeout=30000) {
    const selector='[data-testid="'+kind+'-row"]';
    const deadline=Date.now()+timeout;
    let lastRefresh=0;
    while(Date.now()<deadline) {
        const found=await browser.eval((sel,needle)=>{
            const row=[...document.querySelectorAll(sel)].find(e=>e.textContent.includes(needle));
            return row?{text:row.innerText, taskId:row.dataset.taskId||null}:null;
        },selector,expectedText);
        if(found)return found;
        const next=await browser.eval(()=>[...document.querySelectorAll('button')].some(e=>e.textContent.trim()==='下一页'&&!e.disabled));
        if(next) await browser.click('button','下一页');
        else if(Date.now()-lastRefresh>1500) {await refresh();lastRefresh=Date.now();}
        await delay(250);
    }
    throw Error('未在页面找到 '+kind+' · '+expectedText);
}

async function main() {
    const env=values['env-file']
        ? {...parseEnv(await fs.readFile(values['env-file'],'utf8')),...process.env} : process.env;
    const webUrl=(env.WEB_URL||'http://127.0.0.1:8080').replace(/\/$/,'');
    const intake=(env.INTAKE_URL||'http://127.0.0.1:8081').replace(/\/$/,'');
    const user=required(env,'WEB_USER'),password=required(env,'WEB_PASSWORD');
    stage='提交模拟航班';
    const result=await fetch(intake+'/api/v1/acdm',{method:'POST',headers:{
        'Content-Type':'application/xml',Authorization:'Bearer '+required(env,'INTAKE_TOKEN')
    },body:xml,signal:AbortSignal.timeout(15000)});
    if(![200,201].includes(result.status))throw Error('接入响应 HTTP '+result.status);
    const receipt=await result.json();
    if(receipt.flightId!==flightId||receipt.disposition!=='APPLIED'||receipt.legRevision!==1)throw Error('接入回执不符合模拟航段');
    passed(stage,{flightId,eventId:receipt.eventId,legRevision:receipt.legRevision,duplicate:receipt.duplicate});
    stage='网页登录';
    const browser=await launch(env);
    const {product}=await browser.call('Browser.getVersion');
    await browser.call('Page.navigate',{url:webUrl+'/'});
    await browser.type('[data-testid="login-user"]',user);
    await browser.type('[data-testid="login-password"]',password);
    await browser.click('[data-testid="login-submit"]');
    await until(()=>browser.eval(()=>!!document.querySelector('nav')),'调度菜单');
    passed(stage,{browser:product});
    stage='航班动态与引擎消费位点';
    const nav=label=>browser.click('nav button',label);
    await nav('航班动态');
    const flightsRefresh=()=>nav('航班动态');
    await locateRow(browser,'flight',flightId,flightsRefresh);
    await until(async()=>{
        const ok=await browser.eval((id,n)=>[...document.querySelectorAll('[data-testid="flight-row"]')].some(e=>
            e.innerText.includes(id)&&e.innerText.includes(n)&&e.innerText.includes('已处理')&&/1\s*\/\s*1/.test(e.innerText)),flightId,flightNo);
        if(!ok){await flightsRefresh();await locateRow(browser,'flight',flightId,flightsRefresh);}
        return ok;
    },'航段版本 1 / 1',40000);
    passed(stage,{acceptedRevision:1,appliedRevision:1});
    stage='选择保障任务与名额';
    async function selectTask() {
        await nav('任务分工');
        const task=await locateRow(browser,'task',flightNo,()=>nav('任务分工'));
        await browser.click('[data-testid="task-row"] button',flightNo);
        await until(()=>browser.eval(n=>document.querySelector('.detail-heading')?.textContent.includes(n),flightNo),'所选任务详情');
        return task;
    }
    const task=await selectTask();
    const slot=await until(()=>browser.eval(()=>document.querySelector('[data-testid="slot-select"]')?.value),'生成的岗位名额');
    await browser.select('[data-testid="slot-select"]',slot);
    passed(stage,{taskId:task.taskId,slotId:slot});
    stage='选人并提交正式分工';
    const old=await browser.eval(()=>document.querySelector('.summary b')?.textContent||'');
    const chosen=await until(()=>browser.eval(oldText=>{
        const opts=[...(document.querySelector('[data-testid="person-select"]')?.options||[])];
        const opt=opts.find(o=>o.value&&o.text.includes('可选')&&!oldText.includes(o.text.split(' · ')[0]));
        return opt&&{id:opt.value,name:opt.text.split(' · ')[0]};
    },old),'当前名额可选的其他人员');
    await browser.select('[data-testid="person-select"]',chosen.id);
    const reason='浏览器模拟确认 '+randomUUID().slice(0,12);
    await browser.type('input[placeholder="填写本次决定的依据"]',reason);
    await browser.click('[data-testid="confirm-assignment"]');
    async function visibleConfirmation() {
        return browser.eval((name,operator)=>{
            const summary=document.querySelector('.detail .summary');
            return !!summary&&summary.querySelector('b')?.textContent.trim()==='已确认 · '+name&&
                   [...summary.querySelectorAll('small')].some(e=>e.textContent.startsWith(operator+' 确认于 '));
        },chosen.name,user);
    }
    await until(visibleConfirmation,'收到回执后显示人员与确认人');
    passed(stage,{personId:chosen.id,replacedEarlierTestAssignment:old.startsWith('已确认')});
    stage='整页刷新核对有效分工';
    await browser.call('Page.reload',{ignoreCache:true});
    await until(()=>browser.eval(()=>!!document.querySelector('nav')),'刷新后保留登录');
    const persisted=await selectTask();
    await until(visibleConfirmation,'刷新后确认人员和操作者');
    if(persisted.taskId!==task.taskId||!(/1\s*\/\s*1/.test(persisted.text)))throw Error('刷新后名额计数不符');
    passed(stage,{taskId:persisted.taskId,assigned:1,required:1,operatorMatched:true});
    stage='核对正式决定历史';
    await nav('确认记录');
    const history=await locateRow(browser,'history',reason,()=>nav('确认记录'));
    if(!history.text.includes(flightNo)||!history.text.includes(chosen.name)||!history.text.includes(user))
        throw Error('确认历史与本次分工不一致');
    passed(stage,{flightNo,personId:chosen.id,reasonMatched:true,operatorMatched:true});
    if(values['review-flight']) {
        stage='核对本站待辨认报文';
        await nav('待核报文');
        const issue=await locateRow(browser,'intake-review',values['review-flight'],()=>nav('待核报文'));
        if(!issue.text.includes('待辨认')) throw Error('指定航段缺少待辨认标记');
        const hasReason=await browser.eval(id=>[...document.querySelectorAll('[data-testid="intake-review-row"]')]
            .some(row=>row.innerText.includes(id)&&row.innerText.includes('待辨认')&&
                row.cells[4]?.innerText.trim().length>5&&row.cells[4]?.querySelector('small')?.innerText.trim().length>0),
            values['review-flight']);
        if(!hasReason)throw Error('待辨认行缺少原因或需核实的信息');
        passed(stage,{flightId:values['review-flight'],disposition:'待辨认',reviewFieldsVisible:true});
    }
    return {outcome:'PASS',flightId,flightNo,steps};
}

async function cleanup() {
    if(instrument){try{await instrument.call('Browser.close');}catch{}instrument.ws.close();}
    if(child&&child.exitCode===null){
        const exited=once(child,'exit').catch(()=>{});
        await Promise.race([exited,delay(1000)]);
        if(child.exitCode===null){child.kill();await Promise.race([exited,delay(2000)]);}
    }
    if(profile&&path.dirname(path.resolve(profile))===path.resolve(tmpdir())&&/^airport-browser-e2e-[\w-]+$/.test(path.basename(profile))){
        await fs.rm(profile,{recursive:true,force:true,maxRetries:8,retryDelay:250});
    }
}
(async()=>{
    let report;
    try {report=await main();}
    catch(err){process.exitCode=1;report={outcome:'FAIL',stage,error:err.message,steps};}
    try{await cleanup();}catch{process.exitCode=1;report.cleanup='隔离浏览器临时目录未完全清理';}
    const output=JSON.stringify(report,null,2)+'\n';
    if(values.out){const dest=path.resolve(values.out);await fs.mkdir(path.dirname(dest),{recursive:true});await fs.writeFile(dest,output);}
    process.stdout.write(output);
})().catch(()=>{process.exitCode=1;process.stderr.write('浏览器证据写入失败\n');});
