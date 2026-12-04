// Playwright and a Chromium browser are required on the verification workstation.
const fs = require('node:fs/promises')
const path = require('node:path')
const assert = require('node:assert/strict')
const { parseEnv } = require('node:util')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')

async function run() {
  const env = { ...parseEnv(await fs.readFile(process.env.DEMO_ENV || '.env','utf8')), ...process.env }
  const root = process.env.WEB_URL || 'http://127.0.0.1:8080'
  const output = path.resolve(process.env.SCREEN_OUTPUT || 'verification-output/browser')
  const report = JSON.parse(await fs.readFile(process.env.SHIFT_REPORT || 'evidence/2.1-shift-workbench.json','utf8'))
  await fs.mkdir(output,{recursive:true})
  const browser = await chromium.launch({
    headless:true,
    ...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})
  })
  try {
    const page=await browser.newPage({viewport:{width:1480,height:1020},locale:'zh-CN',timezoneId:'Asia/Shanghai'})
    const issues=[]
    page.on('pageerror',err=>issues.push(err.message))
    await page.goto(root)
    await page.getByTestId('login-user').fill(env.WEB_USER||'dispatcher')
    await page.getByTestId('login-password').fill(env.WEB_PASSWORD)
    await page.getByTestId('login-submit').click()
    const menu=name=>page.locator('nav').getByRole('button',{name,exact:true})
    await menu('人员日历').click()
    await page.getByLabel('值班日期（UTC）').fill('2026-12-04')
    await page.getByRole('button',{name:'查询',exact:true}).click()
    await page.getByRole('heading',{name:'半小时保障需求'}).waitFor()
    await page.getByRole('heading',{name:'李明 · P01'}).waitFor()
    await page.screenshot({path:path.join(output,'人员日历.png')})
    await menu('派工前核查').click()
    await page.getByRole('button',{name:'基础资料登记',exact:true}).click()
    await page.getByLabel('资料种类').selectOption('TRANSIT')
    await page.getByText('从机场路网编制转场分钟',{exact:true}).click()
    await page.getByLabel('机位与路网点位').fill('stand,node,sameStandMinutes\nA,S,0\nB,T,0')
    await page.getByLabel('道路、有向耗时和封闭状态').fill('from,to,mode,minutes,closed\nS,T,BUS,8,0\nT,S,BUS,15,0')
    await page.getByLabel('本次通行方式').fill('BUS')
    await page.getByRole('button',{name:'核算可达路径'}).click()
    await page.getByText('可编制 4 个方向',{exact:false}).waitFor()
    await page.getByRole('button',{name:'将本批可达方向填入待登记区'}).click()
    await page.getByRole('button',{name:'预检资料',exact:true}).click()
    await page.getByRole('heading',{name:'预检结果'}).waitFor()
    await menu('接入值守').click()
    const sample=report.checks.find(c=>c.trace).trace
    const date=sample.steps[0].item.received.slice(0,10)
    await page.getByLabel('入库日期（UTC）').fill(date)
    await page.getByLabel('航段标识',{exact:true}).fill(sample.flightId)
    await page.getByRole('button',{name:'读取运行情况'}).click()
    await page.getByRole('button',{name:'查看航段',exact:true}).click()
    await page.getByRole('heading',{name:'航班修订与任务生成'}).waitFor()
    await page.getByRole('button',{name:'查看任务',exact:true}).click()
    await page.getByTestId('person-select').selectOption('P01')
    await page.getByRole('button',{name:'查看选人依据与比较'}).click()
    await page.getByLabel('并列核对其他候选人').selectOption('P02')
    await page.getByRole('heading',{name:/周宁 · P02/}).waitFor()
    await menu('班次清点').click()
    await page.getByLabel('班次',{exact:true}).fill('2026-12-04')
    await page.getByRole('button',{name:'清点',exact:true}).click()
    await page.getByRole('button',{name:'比较班末清点',exact:true}).click()
    await page.getByRole('button',{name:'逐名额比较'}).click()
    await page.getByRole('heading',{name:/个名额有变化/}).waitFor()
    assert.deepEqual(issues,[])
    await fs.writeFile(path.join(output,'browser.json'),JSON.stringify({passed:true,
      checks:['人员日历','路网编制进入真实预检','单航段值守与修订','两人候选核对','班末清点差异'],pageErrors:issues},null,2))
  } finally { await browser.close() }
}
run().catch(e=>{console.error(e.message);process.exitCode=1})
