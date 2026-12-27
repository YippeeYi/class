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
      // Fixed first choices make the same graph reproducible in both engines.
      Math.random=()=>location.pathname.endsWith("/games/links/") && location.search.includes("full") ? 0.9 : 0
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
    const cards=main.locator('a > [data-slot="card"]')
    assert.deepEqual(await cards.locator('h2').allTextContents(),['答题','连线','猜人','考试'])
    assert.deepEqual(await cards.locator('p').allTextContents(),['重温往事中的细节。','沿共同记录连接人物。','根据线索推理人物。','参加每日考试或好友挑战。'])
    const boxes=await cards.evaluateAll(items=>items.map(card=>{
      const rect=card.getBoundingClientRect(), note=card.querySelector('p')
      const offsets=[...card.querySelectorAll('svg,h2,p')].map(el=>{
        const box=el.getBoundingClientRect()
        return [Math.round(box.left-rect.left),Math.round(box.top-rect.top)]
      })
      return {top:rect.top,height:rect.height,width:Math.round(rect.width),offsets,
        lines:Math.round(note.offsetHeight/parseFloat(getComputedStyle(note).lineHeight))}
    }))
    for(const box of boxes){
      assert.equal(box.lines,1)
      assert.equal(box.offsets.length,4)
      assert.deepEqual({...box,top:0},{...boxes[0],top:0})
    }
    assert.equal(new Set(boxes.map(box=>box.top)).size,width===1280?2:4)
    if(width===1280){
      const color=card=>card.evaluate(el=>getComputedStyle(el).backgroundColor)
      const paper=await color(cards.first())
      for(let i=0;i<4;i++){
        await cards.nth(i).hover()
        await page.waitForFunction(({i,paper})=>getComputedStyle(document.querySelectorAll('#page-content a > [data-slot="card"]')[i]).backgroundColor!==paper,{i,paper})
        await capture('hover'+i)
      }
      await page.mouse.move(0,0)
      const links=main.locator('a')
      await links.first().focus()
      // macOS WebKit uses Option-Tab to include links in keyboard traversal.
      const tab=engine===webkit && process.platform==='darwin'?'Alt+Tab':'Tab'
      await page.keyboard.press(tab)
      assert.ok(await links.nth(1).evaluate(el=>el.matches(':focus-visible')))
      await page.keyboard.press('Shift+'+tab)
      await page.keyboard.press('Enter')
    }else await game('quiz')
    await page.locator('.quiz-question-prompt').waitFor()
    await back()
    // The eight-person ring offers both a three-step and a five-step path to 小乙.
    await page.evaluate(()=>{Math.random=()=>0.5})
    await game('links')
    const event=n=>main.getByRole('button',{name:new RegExp('参加第'+n+'场')})
    const confirm=button('确认')
    const options=main.locator('button[aria-pressed]')
    const step=async (n,person)=>{
      await click(event(n))
      await click(button(person))
      await click(confirm)
    }
    await event(4).waitFor()
    assert.ok(await confirm.isDisabled())
    const original=await options.allTextContents()
    assert.equal(original.length,7)
    await capture('links')
    if(!mobile){
      for(const option of [button('小丁'),event(5)]){
        const geometry=()=>option.evaluate(el=>{
          const r=el.getBoundingClientRect()
          return [r.x,r.y+scrollY,r.width,r.height,el.scrollHeight]
        })
        await option.scrollIntoViewIfNeeded()
        const originalBox=await geometry()
        await option.hover()
        await page.mouse.down()
        await option.evaluate(el=>Promise.all(el.getAnimations().map(a=>a.finished)))
        assert.deepEqual(await geometry(),originalBox)
        await page.mouse.up()
        assert.deepEqual(await geometry(),originalBox)
      }
      await click(button('重新开始'))
    }
    await click(button('小丁'))
    assert.ok(await confirm.isDisabled())
    await click(event(5))
    await click(confirm)
    await main.getByText('回答错误，请重新选择').waitFor()
    assert.deepEqual(await options.allTextContents(),original)
    assert.equal(await main.locator('button[aria-pressed=true]').count(),2)
    assert.ok(await button('上一步').isDisabled())
    await capture('wrong')
    await click(event(4))
    if(mobile) await click(confirm)
    else await confirm.press('Enter')
    await main.getByText('已走 1 步').waitFor()
    assert.equal(await button('小戊').count(),0)
    await click(button('上一步'))
    await main.getByText('已走 0 步').waitFor()
    await step(5,'小己')
    await main.getByText('已走 1 步').waitFor()
    await click(button('重新开始'))
    await main.getByText('已走 0 步').waitFor()
    await click(button('给出答案'))
    await main.getByText('参考最短路径 · 3 步').waitFor()
    assert.equal(await main.getByRole('link',{name:'读原文'}).count(),3)
    await click(button('再来一轮'))
    await step(4,'小丁')
    await click(button('给出答案'))
    await main.getByText('参考最短路径 · 3 步').waitFor()
    assert.equal(await main.getByRole('link',{name:'读原文'}).count(),3)
    await click(button('再来一轮'))
    await step(5,'小己')
    await click(button('给出答案'))
    await main.getByText('已走路径与后续答案 · 5 步').waitFor()
    await main.getByText('参考最短路径 · 3 步').waitFor()
    assert.equal(await main.getByRole('link',{name:'读原文'}).count(),8)
    assert.deepEqual(await main.locator('a[href*="person?id="]').allTextContents(),
      ['小戊','小丁','小丙','小乙','小戊','小己','小庚','小辛','小甲','小乙'])
    assert.doesNotMatch(await main.innerText(),/抵达终点！/)
    await capture('answer')
    await click(button('再来一轮'))
    await step(4,'小丁')
    await step(3,'小丙')
    await step(2,'小乙')
    await main.getByText('你的路径 · 3 步').waitFor()
    assert.equal(await main.getByText('参考最短路径 · 3 步').count(),0)
    assert.equal(await main.getByRole('link',{name:'读原文'}).count(),3)
    await click(button('2024-05-04').first())
    await main.locator('.record-markup').first().waitFor()
    await capture('path')
    await back()
    await page.evaluate(()=>{Math.random=()=>0})
    await game('guess')
    await main.getByText('初始线索').waitFor()
    assert.doesNotMatch(await main.innerText(),/小甲|共同出现|最短距离/)
    await pick(1,!mobile)
    await main.getByText('未猜中').waitFor()
    assert.ok(await button('提交猜测').isDisabled())
    await main.getByText(/线索 2/).waitFor()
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
    await main.getByText('线索 4').waitFor()
    assert.doesNotMatch(await main.innerText(),/符合|小甲|最短距离|重合/)
    for(const i of [4,5,6])await pick(i)
    await main.getByText(/六次机会已用完/).waitFor()
    assert.equal(await main.locator('li').count(),6)
    await capture('loss')
    await click(button('再来一轮'))
    await pick(1)
    await main.getByText(/第 1 次猜中/).waitFor()
    assert.ok(await main.locator('a[href*="person?id="]').count())
    assert.equal(hiddenReads,0)
    await click(main.getByRole('link',{name:'读原文'}).first())
    await page.locator('[id^=record-]').first().waitFor()
    full=true
    await page.goto(origin+'games/links/?full')
    await main.getByRole('button',{name:/受限事件/}).waitFor()
    await click(main.getByRole('button',{name:/受限事件/}))
    await page.evaluate(()=>{Math.random=()=>0})
    full=false
    await page.evaluate(()=>window.dispatchEvent(new Event('online')))
    await main.getByRole('button',{name:/受限事件/}).waitFor({state:'detached'})
    await event(1).waitFor()
    assert.equal(await main.locator('button[aria-pressed=true]').count(),0)
    await capture('links-cleared')
    full=true
    await page.goto(origin+'games/guess/?full')
    await pick(8)
    await click(button('重新开始'))
    await main.getByText('剩余 6 次').waitFor()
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
    console.log(engine.name(),width,'navigation, paths, six guesses, scope change, revocation passed')
  } finally {await ctx.close()}
 }
} finally {await browser.close();site.httpServer.close()}
