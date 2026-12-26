import assert from 'node:assert/strict'
import path from 'node:path'
import { preview } from 'vite'
import { chromium, webkit } from 'playwright'
import { findSystemChromium } from './layout/browser-runtime.mjs'

const uuid = n=>'dea19503-d90e-48a0-9542-'+String(n).padStart(12,'0')
const people = Array.from('甲乙丙丁戊己庚辛藏', (name,i)=>({
  id:'s'+i,archive_id:uuid(100+i),name:'小'+name,role:'student',
}))
const records=people.map((person,i)=>{
  const next=people[(i+1)%8]
  const date='2024-05-'+String(i+1).padStart(2,'0')
  return {archive_id:uuid(i), record_date:date, chapter:i===4?'continuation':'main',
    source_kind:'paper', hidden:i===8,visible_order:i,author:'s0',
    content:date+'，[[person:'+person.id+'|'+person.name+']]和[[person:'+next.id+'|'+next.name+']]'+
      (i===8?'受限事件':'参加第'+(i+1)+'场接力。')}
})
records.push({...records[0],archive_id:uuid(20),content:'事件日期不明',record_date:'2024-05',written_date:'2024-05-04'})
const root=path.resolve('frontend')
const site=await preview({root,configFile:path.join(root,'vite.config.ts'),logLevel:'error',preview:{host:'127.0.0.1',port:0}})
const origin=site.resolvedUrls.local[0]
const engine=process.env.CLASS_RECORD_BROWSER==='webkit'?webkit:chromium
const browser=await engine.launch({headless:true,...(engine===chromium?{executablePath:await findSystemChromium()}:{})})
const shots=process.env.GAME_SHOTS
try {
 for(const width of [1280,320,768]){
  const mobile=width===320
  const ctx=await browser.newContext({viewport:{width,height:mobile?730:860},hasTouch:mobile,isMobile:mobile,serviceWorkers:'block',reducedMotion:mobile?'reduce':'no-preference'})
  let full=false,valid=true,fullVersion='2',hiddenReads=0
  const errors=[]
  try{
    await ctx.addInitScript(()=>{
      const t=new Date().toISOString()
      localStorage.setItem('classRecord:inviteAccess',JSON.stringify({type:'invite',token:'game-sample',authorizedAt:t}))
      localStorage.setItem('classRecord:lastVisitAt',t)
      if(location.search.includes('full'))sessionStorage.setItem('classRecord:fullRequested',t)
      // Fixed first choices make the same graph and chronology reproducible in both engines.
      Math.random=()=>0
    })
    await ctx.route('**/*',r=>r.request().url().startsWith(origin)?r.continue():r.abort())
    await ctx.route('https://api.github.com/**',r=>r.fulfill({json:{stargazers_count:0}}))
    await ctx.route('https://*.supabase.co/**',r=>{
      const req=r.request(), url=new URL(req.url()), key=url.pathname.split('/').pop()
      const headers={'access-control-allow-origin':'*','access-control-allow-headers':'*','content-type':'application/json'}
      if(req.method()==='OPTIONS')return r.fulfill({status:204,headers})
      const send=value=>r.fulfill({headers,body:JSON.stringify(value)})
      if(key==='refresh_invite_access')return send(valid)
      if(key==='get_class_data_version')return send('1')
      if(key==='get_class_full_version')return send(full&&valid?fullVersion:null)
      if(key==='has_class_record_admin_access')return send(full&&valid)
      if(key==='class_people')return send(people)
      if(key==='class_archive_records'){
        const hidden=url.searchParams.get('hidden')==='eq.true'
        if(hidden)hiddenReads++
        return send(records.filter(row=>row.hidden===hidden && (!hidden||full)))
      }
      if(key==='get_class_annotations')return send({})
      return send([])
    })
    const page=await ctx.newPage()
    page.setDefaultTimeout(9000)
    page.on('pageerror',e=>errors.push(e.message))
    const button=name=>page.getByRole('button',{name,exact:true})
    const click=el=>mobile?el.tap():el.click()
    const main=page.locator('#page-content')
    const back=()=>click(page.locator('.app-topbar a[href$="/games"]'))
    const game=slug=>click(main.locator('a[href$="/'+slug+'"]'))
    const capture=async name=>{
      await page.evaluate(()=>document.fonts.ready)
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),name+' page overflow')
      assert.deepEqual(await main.locator('button,h1:not(.sr-only),h2,[data-slot="card"]').evaluateAll(els=>els.filter(el=>el.clientWidth && el.scrollWidth>el.clientWidth+2).map(el=>el.innerText.slice(0,22))),[],name+' control overflow')
      if(shots)await page.screenshot({path:path.join(shots,name+width+'.png'),animations:'disabled'})
      if(!full)assert.doesNotMatch(await main.innerText(),/受限事件|小藏/)
    }
    const pick=async(i,keyboard=false)=>{
      await click(page.getByLabel('选择同学',{exact:true}))
      const filter=page.getByLabel('搜索班级成员')
      await filter.fill(people[i].name.slice(1))
      const option=page.getByRole('option',{name:people[i].name})
      await option.waitFor()
      if(keyboard){await filter.press('ArrowDown');await page.keyboard.press('Enter')}
      else await click(option)
      await filter.waitFor({state:'detached'})
      await click(button('提交猜测'))
    }
    await page.goto(origin+'games/')
    await main.getByRole('heading',{name:'游戏',exact:true}).waitFor()
    assert.equal(await main.locator('a').count(),4)
    assert.equal(await page.locator('.app-sidebar-navigation a[href$="/quiz"]').count(),0)
    await capture('hub')
    await game('quiz')
    await page.locator('.quiz-question-prompt').waitFor()
    await back()
    await game('links')
    const first=main.getByRole('button',{name:/参加第1场/})
    await first.waitFor()
    await capture('links')
    await click(first)
    await click(button('上一步'))
    await click(first)
    await click(button('小乙'))
    await main.getByText('已走 1 步').waitFor()
    await click(button('上一步'))
    await main.getByText('已走 0 步').waitFor()
    await click(first)
    await click(button('重新开始'))
    await click(first)
    await click(button('小乙'))
    await click(main.getByRole('button',{name:/参加第2场/}))
    await click(button('小丙'))
    await main.getByText('参考最短路径 · 2 步').waitFor()
    assert.equal(await main.getByRole('link',{name:'读原文'}).count(),4)
    await click(button('2024-05-01').first())
    await main.locator('.record-markup').first().waitFor()
    await capture('path')
    await back()
    await game('guess')
    await pick(1,!mobile)
    await main.getByText('共同出现 1 则').waitFor()
    await main.getByText('最短距离 1 步').waitFor()
    await main.getByText('重合 1 个月').waitFor()
    assert.ok(await button('提交猜测').isDisabled())
    await capture('guess')
    await click(page.getByLabel('选择同学',{exact:true}))
    const filter=page.getByLabel('搜索班级成员')
    await filter.fill('乙')
    await page.getByText('没有匹配的班级成员').waitFor()
    await filter.fill('藏')
    assert.equal(await page.getByRole('option').count(),0)
    await filter.press('Escape')
    await filter.waitFor({state:'detached'})
    for(const i of [2,3])await pick(i)
    await click(main.getByText('查看符合线索的同学'))
    await main.locator('details').getByText('小甲',{exact:true}).waitFor()
    for(const i of [4,5,6])await pick(i)
    await main.getByText(/六次机会已用完/).waitFor()
    assert.equal(await main.locator('li').count(),6)
    await capture('loss')
    await click(button('再来一轮'))
    await pick(1)
    await main.getByText(/第 1 次猜中/).waitFor()
    assert.ok(await main.locator('a[href*="person?id="]').count())
    await back()
    await game('order')
    const prompt=main.getByLabel('待排序记录')
    assert.match(await prompt.innerText(),/〔日期〕/)
    assert.doesNotMatch(await prompt.innerText(),/2024|05-02/)
    await capture('order')
    for(let i=1;i<8;i++){
      const slots=main.getByRole('button',{name:/^位置/})
      assert.equal(await slots.count(),i+1)
      await click(i===1?slots.first():slots.last())
      await main.getByText(i===1?/顺序有误，已归位/:/顺序正确/).waitFor()
      if(i<7)await click(button('下一则'))
    }
    await main.getByText('本轮结束 · 最长连续答对 6 次').waitFor()
    assert.equal(await main.getByRole('link',{name:'读原文'}).count(),8)
    assert.equal(await main.getByText('事件日期不明').count(),0)
    await capture('timeline')
    assert.equal(hiddenReads,0)
    await click(main.getByRole('link',{name:'读原文'}).first())
    await page.locator('#record-'+uuid(0)).waitFor()
    full=true
    await page.goto(origin+'games/guess/?full')
    await pick(8)
    await main.getByText('剩余 5 次').waitFor()
    assert.ok(hiddenReads>0)
    assert.equal(await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage]).includes('受限事件')),false)
    fullVersion='3'
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
    await main.getByText('剩余 6 次').waitFor()
    await pick(8)
    full=false
    await page.evaluate(()=>window.dispatchEvent(new Event('online')))
    await main.getByText('剩余 6 次').waitFor()
    await capture('cleared')
    await click(page.getByLabel('选择同学',{exact:true}))
    await filter.fill('藏')
    await page.getByText('没有匹配的班级成员').waitFor()
    await filter.press('Escape')
    await filter.waitFor({state:'detached'})
    await pick(1)
    valid=false
    await page.evaluate(()=>window.dispatchEvent(new Event('online')))
    await page.locator('#invite-code').waitFor()
    assert.equal(await main.getByText(/剩余 5 次/).count(),0)
    assert.deepEqual(errors,[])
    console.log(engine.name(),width,'navigation, paths, six guesses, order, scope change, revocation passed')
  } finally {await ctx.close()}
 }
} finally {await browser.close();site.httpServer.close()}
