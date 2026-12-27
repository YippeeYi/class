import assert from 'node:assert/strict'
import { chromium, webkit } from 'playwright'
import { findSystemChromium } from './layout/browser-runtime.mjs'
import { startSample } from './preview-sample.mjs'
import { examFixture } from './test-exams.mjs'

const fixtures=await examFixture()
const {server,url}=await startSample(0,undefined,fixtures)
const engine=process.env.CLASS_RECORD_BROWSER==='webkit'?webkit:chromium
const browser=await engine.launch({headless:true,...(engine===chromium?{executablePath:await findSystemChromium()}:{})})
const errors=[]
const home=url+'games/exam/'
async function device(token,width,path=home){
  const mobile=width<600
  const page=await browser.newPage({viewport:{width,height:mobile?740:930},hasTouch:mobile,isMobile:mobile,serviceWorkers:'block',reducedMotion:mobile?'reduce':'no-preference'})
  page.setDefaultTimeout(9000)
  page.on('pageerror',e=>errors.push(e.message))
  await page.route('**/*',r=>r.request().url().startsWith(url.slice(0,-6))?r.continue():r.abort())
  await page.addInitScript(value=>{
    if(!sessionStorage.getItem('started')){
      const t=new Date().toISOString()
      localStorage.setItem('classRecord:inviteAccess',JSON.stringify({type:'invite',token:value,authorizedAt:t}))
      localStorage.setItem('classRecord:lastVisitAt',t)
      sessionStorage.setItem('started','1')
    }
  },token)
  const button=name=>page.getByRole('button',{name,exact:true})
  const click=el=>mobile?el.tap():el.click()
  const press=name=>click(button(name))
  const jump=async n=>{
    await click(page.getByRole('button',{name:new RegExp('^第 '+n+' 题，')}))
    await page.getByText('第 '+n+' 题 ·',{exact:false}).first().waitFor()
  }
  const capture=async name=>{
    await page.evaluate(()=>document.fonts.ready)
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),name+' overflow')
    assert.deepEqual(await page.locator('#page-content button, #page-content [data-slot="card"]').evaluateAll(rows=>rows.filter(n=>n.clientWidth && n.scrollWidth>n.clientWidth+2).map(n=>n.innerText.slice(0,30))),[],name+' control overflow')
    if(process.env.EXAM_SHOTS)await page.screenshot({path:process.env.EXAM_SHOTS+'/'+name+width+'.png',animations:'disabled',fullPage:true})
  }
  await page.goto(path)
  return {page,button,press,click,jump,capture}
}
try{
  const desktop=await device('DEMO',1280)
  const mobile=await device('DEMO-ADMIN',320)
  for(const d of [desktop,mobile]){
    const {page,press,click,jump,capture}=d
    await d.button('进入每日试卷').waitFor()
    await capture('lobby')
    await press('进入每日试卷')
    await jump(1)
    const choices=page.locator('#page-content .quiz-option')
    assert.equal(await choices.count(),4)
    await click(choices.first())
    await capture('choice')
    await jump(9)
    await click(choices.last())
    await jump(11)
    await page.getByLabel('填写答案').fill('填空练习')
    await jump(13)
    await page.getByLabel('第 1 步共同记录').selectOption('0')
    await page.getByLabel('第 1 步到达人物').selectOption({index:1})
    await capture('links')
    await jump(15)
    await click(page.getByLabel('选择同学',{exact:true}))
    await page.getByLabel('搜索班级成员').fill('甲')
    await click(page.getByRole('option',{name:'小甲'}))
    await capture('memory')
    await press('交卷')
    await page.getByText(/还有 12 题/).waitFor()
    await press('继续作答')
    assert.doesNotMatch(await page.locator('#page-content').innerText(),/参考答案|排行榜名次|原文 1|第39场|第40场|遮蔽样例/)
  }
  assert.equal(desktop.page.url(),mobile.page.url())
  assert.deepEqual(errors,[])
  console.log(engine.name(),'desktop/mobile daily paper, navigation, editing, partial answers and confirmation passed.')
}finally{
  await browser.close()
  server.close()
  await fixtures.db.close()
}
