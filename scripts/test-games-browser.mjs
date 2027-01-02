import { checkFill, compareSidebars, flat } from './layout/game-views.mjs'
import assert from 'node:assert/strict'
import path from 'node:path'
import { classmates,events } from './sample/deduction.mjs'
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
    content:'[[person:'+person.id+'|'+person.name+']]和[[person:'+next.id+'|'+next.name+']]'+
      (i===8?'受限事件':'参加第'+(i+1)+'场接力。')}
})
// The hidden start also needs a second way out, independent of the first record.
records.push({...records[8],archive_id:uuid(9),visible_order:10,
  content:'[[person:s8|小藏]]和[[person:s6|小庚]]的另一则记录。'})
const numberStyle=el=>el.evaluate(node=>{
  const {fontSize,fontWeight,fontStyle,fontVariantNumeric,color}=getComputedStyle(node)
  return [fontSize,fontWeight,fontStyle,fontVariantNumeric,color]
})

async function checkMaterials(page,origin,width,current,secondary){
  const rows=Array.from({length:14},(_,i)=>({
    material_id:'book'+i,archive_id:uuid(800+i),content:'资料正文',
    title:i===1?'同学们共同整理的春季运动会报名表与各班参赛须知':'资料'+(i+1),
  }))
  await page.route('**/rest/v1/class_materials*',r=>r.fulfill({json:rows,headers:{'access-control-allow-origin':'*'}}))
  await page.goto(origin+'materials/?id='+rows[1].archive_id)
  const index=page.locator('.material-index')
  const title=page.locator('#material-title')
  const counter=index.locator('[aria-live=polite][aria-atomic=true] .numeric-value')
  const previous=page.getByRole('button',{name:'上一份资料'})
  const next=page.getByRole('button',{name:'下一份资料'})
  const check=async n=>{
    await title.filter({hasText:rows[n-1].title}).waitFor()
    assert.equal(await title.textContent(),rows[n-1].title)
    assert.equal(await counter.locator('..').textContent(),n+' / 14')
    assert.equal(await previous.isDisabled(),n===1)
    assert.equal(await next.isDisabled(),n===14)
    assert.equal(await index.locator('[role=progressbar]').count(),0)
  }
  await check(2)
  assert.deepEqual(await numberStyle(counter),current)
  assert.deepEqual(await numberStyle(counter.locator('..')),secondary)
  const list=index.locator('nav')
  const buttons=list.locator('button')
  const picker=index.locator('.material-picker')
  if(width===1280){
    const verify=async name=>{
      const state=await buttons.evaluateAll(items=>items.map(b=>{
        const s=getComputedStyle(b,'::before'),num=b.querySelector('strong')
        return [b.hasAttribute('aria-current'),s.content!=='none'&&s.clipPath.startsWith('polygon('),
          getComputedStyle(num).color===s.backgroundColor,num.getAttribute('aria-hidden'),b.scrollWidth<=b.clientWidth+1]
      }))
      assert.equal(state.length,14)
      assert.equal(state.filter(([selected])=>selected).length,1)
      for(const [selected,wedge,seal,hidden,fits] of state){
        assert.equal(wedge,selected)
        if(selected)assert(seal)
        assert.equal(hidden,'true')
        assert(fits)
      }
      if(shots)await page.screenshot({path:path.join(shots,name+'.png'),animations:'disabled'})
    }
    const geometry=()=>list.evaluate(nav=>[
      nav.closest('[data-slot=scroll-area-viewport]').scrollTop,
      ...[...nav.querySelectorAll('button,strong,button>span')].map(el=>[el.offsetLeft,el.offsetTop,el.offsetWidth,el.offsetHeight])
    ])
    await page.evaluate(()=>document.fonts.ready)
    await compareSidebars(page,verify,'materials')
    assert.deepEqual(await numberStyle(buttons.first().locator('strong')),current)
    assert.deepEqual((await list.locator('strong').allTextContents()).slice(0,2),['01','02'])
    assert(await buttons.nth(1).evaluate(el=>el.offsetHeight>el.previousElementSibling.offsetHeight))
    const before=await geometry()
    await previous.click()
    await check(1)
    assert.equal(new URL(page.url()).searchParams.get('id'),'book0')
    await verify('materials-first')
    assert.deepEqual(await geometry(),before)
    await buttons.nth(1).focus()
    await page.keyboard.press('Enter')
    await check(2)
    assert.deepEqual(await geometry(),before)
    await buttons.last().click()
  }else{
    assert(await picker.isVisible()&&!await list.isVisible())
    await previous.click()
    await check(1)
    await picker.click()
    await page.getByRole('listbox').waitFor()
    assert.match(await page.locator('[data-slot=select-content]').evaluate(el=>getComputedStyle(el).boxShadow),/4px 4px 0px/)
    await page.getByRole('option',{name:'资料14',exact:true}).click()
  }
  await check(14)
  await previous.click()
  await check(13)
  await next.click()
  await check(14)
  await page.close()
}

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
  let deduction=false,full=false,valid=true,fullVersion='2',hiddenReads=0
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
      if(key==='get_class_data_version')return send(deduction?'4':'1')
      if(key==='get_class_full_version')return send(full&&valid?fullVersion:null)
      if(key==='has_class_record_admin_access')return send(full&&valid)
      if(key==='class_people')return send(deduction?[...people,...classmates]:people)
      if(key==='class_archive_records'){
        const hidden=url.searchParams.get('hidden')==='eq.true'
        if(hidden)hiddenReads++
        return send((deduction?events:records).filter(row=>row.hidden===hidden && (!hidden||full)))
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
      if(page.url().includes('/games/guess'))assert.equal(await button('重新开始').count(),0)
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),name+' page overflow')
      assert.deepEqual(await main.locator('button,h1:not(.sr-only),h2,[data-slot="card"]').evaluateAll(els=>els.filter(el=>el.clientWidth && el.scrollWidth>el.clientWidth+2).map(el=>el.innerText.slice(0,22))),[],name+' control overflow')
      await flat(main.locator('button,[data-slot=card]'))
      if(shots)await page.screenshot({path:path.join(shots,name+(name.includes('-sidebar-')?'':width)+'.png'),animations:'disabled'})
      if(!full)assert.doesNotMatch(await main.innerText(),/受限事件|小藏/)
    }
    const desktopViews=name=>width===1280 && compareSidebars(page,capture,name)
    const card=main.locator('.quiz-question-card')
    const snapshot=()=>card.evaluate(el=>({
      text:el.textContent,
      state:el.dataset.answerResult,
      scroll:el.querySelector('[data-slot=scroll-area-viewport]').scrollTop,
      options:[...el.querySelectorAll('button')].map(b=>[b.disabled,b.getAttribute('aria-pressed')]),
      input:el.querySelector('textarea')?.value,
    }))
    const resume=async(slug,history=false)=>{
      const size=page.viewportSize()
      await page.setViewportSize({width,height:445})
      await card.locator('[data-slot=scroll-area-viewport]').evaluate(el=>{el.scrollTop=85})
      const before=await snapshot()
      assert(before.scroll>0,slug+' must exercise a scrolled viewport')
      if(width>=1280 && !history)await click(page.locator('.app-sidebar-navigation a[href$="/games"]'))
      else await back()
      await main.locator('a[href$="/'+slug+'"]').waitFor()
      if(history)await page.goBack()
      else await game(slug)
      await card.waitFor()
      assert.deepEqual(await snapshot(),before,slug+' restored round')
      if(history){
        await page.goForward()
        await main.locator('a[href$="/'+slug+'"]').waitFor()
        await page.goBack()
        assert.deepEqual(await snapshot(),before,slug+' forward/back')
      }
      await page.setViewportSize(size)
      await page.evaluate(()=>Promise.all(document.getAnimations().filter(a=>a.effect?.getTiming().iterations===1).map(a=>a.finished.catch(()=>{}))))
    }
    const visit=async(link,selector)=>{
      const before=await snapshot()
      await click(link)
      await page.locator(selector).first().waitFor()
      await page.goBack()
      await card.waitFor()
      assert.deepEqual(await snapshot(),before,'reading round trip')
    }
    const originalLink=main.getByRole('link',{name:'读原文'}).first()
    const pick=async index=>{
      await click(candidates.nth(index))
      await click(button('提交猜测'))
    }
    await page.goto(origin+'games/')
    await main.getByRole('heading',{name:'游戏',exact:true}).waitFor()
    assert.equal(await main.locator('a').count(),4)
    assert.equal(await page.locator('.app-sidebar-navigation a[href$="/quiz"]').count(),0)
    await capture('hub')
    const cards=main.locator('a > [data-slot="card"]')
    assert.deepEqual(await main.locator('a').allTextContents(),['考试每日试卷 · 好友挑战','答题','连线','猜人'])
    const free=main.locator('section').last().locator('a')
    const grid=free.first().locator('..')
    const boxes=await free.evaluateAll(items=>items.map(link=>{
      const r=link.getBoundingClientRect()
      return [Math.round(r.width),r.height,...[...link.querySelectorAll('svg,span')].flatMap(el=>{
        const b=el.getBoundingClientRect()
        return [Math.round(b.x-r.x),Math.round(b.y-r.y)]
      })]
    }))
    for(const box of boxes)assert.deepEqual(box,boxes[0])
    assert(await free.evaluateAll(items=>items.every(link=>{
      const art=link.querySelector('svg').getBoundingClientRect()
      const label=link.querySelector('span').getBoundingClientRect()
      return art.left>label.right && art.height>60 && art.right<=link.getBoundingClientRect().right
    })))
    // Add incomplete rows, then vary the available content width, independently of the viewport.
    const available=await grid.evaluate(g=>g.clientWidth)
    for(const size of [available,...(width===1280?[660,300]:[])]){
      const columns=size>=800?3:size>=480?2:1
      const counts=await grid.evaluate((g,size)=>{
        g.parentElement.parentElement.style.width=size+'px'
        const counts=[]
        for(let n=3;n<=9;n++){
          if(n>3)g.append(g.firstElementChild.cloneNode(true))
          const items=[...g.children].map(a=>a.getBoundingClientRect())
          if(items.some(b=>Math.abs(b.width-items[0].width)>1))throw Error('uneven columns')
          counts.push(new Set(items.map(b=>b.top)).size)
        }
        while(g.children.length>3)g.lastChild.remove()
        g.parentElement.parentElement.style.removeProperty('width')
        return counts
      },size)
      assert.deepEqual(counts,counts.map((_,i)=>Math.ceil((i+3)/columns)))
    }
    if(width===1280){
      const toggle=page.getByRole('button',{name:'切换侧栏'})
      for(const state of ['collapsed','expanded']){
        await toggle.click()
        await page.locator('[data-slot=sidebar][data-state='+state+']').waitFor()
        await page.evaluate(()=>Promise.all(document.getAnimations().filter(a=>a.effect?.getTiming().iterations===1).map(a=>a.finished.catch(()=>{}))))
        assert.equal(await grid.evaluate(g=>getComputedStyle(g).gridTemplateColumns.split(' ').length),3)
        await capture(state)
      }
      await flat(cards.first())
      await desktopViews('hub')
      const color=card=>card.evaluate(el=>getComputedStyle(el).backgroundColor)
      const paper=await color(cards.first())
      for(let i=0;i<4;i++){
        await cards.nth(i).hover()
        await page.waitForFunction(({i,paper})=>getComputedStyle(document.querySelectorAll('#page-content a > [data-slot="card"]')[i]).backgroundColor!==paper,{i,paper})
        await flat(cards.nth(i))
        await capture('hover'+i)
        if(i===3){
          const rect=await cards.nth(i).boundingBox()
          await page.mouse.down()
          await flat(cards.nth(i))
          assert.deepEqual(await cards.nth(i).boundingBox(),rect)
          await capture('entry-pressed')
          await page.mouse.move(0,0)
          await page.mouse.up()
          await page.keyboard.press('Escape')
        }
      }
      await page.mouse.move(0,0)
      const links=main.locator('a')
      await links.first().focus()
      // macOS WebKit uses Option-Tab to include links in keyboard traversal.
      const tab=engine===webkit && process.platform==='darwin'?'Alt+Tab':'Tab'
      await page.keyboard.press(tab)
      assert.ok(await links.nth(1).evaluate(el=>el.matches(':focus-visible')))
      assert.notEqual(await links.nth(1).evaluate(el=>getComputedStyle(el).boxShadow),'none')
      await capture('entry-focus')
      await page.keyboard.press('Enter')
    }else await game('quiz')
    await page.locator('.quiz-question-prompt').waitFor()
    await back()
    await game('quiz')
    await main.locator('.quiz-option').first().waitFor()
    await resume('quiz')
    await desktopViews('choice')
    const numbers=main.locator('.quiz-score .numeric-value')
    const current=await numberStyle(numbers.first())
    const secondary=await numberStyle(numbers.first().locator('..'))
    assert.deepEqual(current.slice(0,4),['18px','850','italic','tabular-nums'])
    assert.deepEqual(secondary.slice(0,4),['13px','400','normal','tabular-nums'])
    assert.equal(await numbers.first().locator('..').textContent(),'正确 0 / 0')
    assert.equal(await main.getByRole('progressbar',{name:'答题正确率'}).count(),1)
    await checkMaterials(await ctx.newPage(),origin,width,current,secondary)
    await click(main.locator('.quiz-option').first())
    await capture('graded')
    await flat(main.locator('.quiz-option').first())
    await visit(originalLink,'[id^=record-]')
    await resume('quiz',true)
    if(width===1280){
      await click(button('选择题'))
      await click(button('判断题'))
      const input=page.locator('#quiz-answer')
      await checkFill(input)
      await desktopViews('fill')
      await input.fill('合成输入 a　B '.repeat(60))
      await resume('quiz')
      assert.equal(await button('选择题').getAttribute('aria-pressed'),'false')
      await flat(button('提交'))
      await capture('long-fill')
      await input.press('Enter')
      assert(await input.isDisabled())
      await visit(originalLink,'[id^=record-]')
      await capture('submitted')
    }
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
    assert.equal(original.length,4)
    const trail=main.getByRole('list',{name:'已走路径'})
    assert.deepEqual(await trail.locator('li').allTextContents(),['小戊'])
    const endpoints=main.locator('.quiz-question-prompt')
    assert.deepEqual(await endpoints.locator('strong').allTextContents(),['小戊','小乙'])
    assert(await endpoints.evaluate(el=>{
      const [start,arrow,goal]=el.firstElementChild.children
      const box=n=>n.getBoundingClientRect()
      const middle=n=>box(n).x+box(n).width/2
      return Math.abs(box(start).width-box(goal).width)<0.01 && Math.abs(middle(arrow)-middle(el))<1 &&
        arrow.matches('svg.lucide-arrow-right.text-primary') &&
        parseFloat(getComputedStyle(start.firstChild).fontSize)<parseFloat(getComputedStyle(start.lastChild).fontSize)
    }))
    const details=button('路径详情')
    assert.equal(await details.count(),0)
    await desktopViews('links')
    await flat(card)
    await flat(event(5))
    await flat(confirm)
    await capture('links')
    const measure=()=>event(5).locator('.quiz-safe-markup').evaluate(el=>{
      const option=el.closest('button')
      const columns=getComputedStyle(option).gridTemplateColumns.split(' ').map(parseFloat)
      return [el.clientWidth,el.clientHeight,columns.at(-1),columns.length,el.scrollWidth]
    })
    const size=await measure()
    console.log('record columns',width,size)
    assert(size[0]>=200 && Math.abs(size[0]-size[2])<=1 && size[1]<100 && size[4]<=size[0]+1)
    assert.equal(size[3],width===1280?2:1)
    // Check painted geometry, including transformed bounds and wrapping during a hold.
    for(const option of [event(5),button('小丁')]){
      await option.scrollIntoViewIfNeeded()
      await page.evaluate(()=>document.fonts.ready)
      if(page.url().includes('/games/guess'))assert.equal(await button('重新开始').count(),0)
      const geometry=()=>option.evaluate(el=>{
        const {scale,translate,transform,fontWeight,fontSize,lineHeight,borderWidth}=getComputedStyle(el)
        const box=el.getBoundingClientRect()
        return [scale,translate,transform,fontWeight,fontSize,lineHeight,borderWidth,box.x,box.y,box.width,box.height,el.scrollHeight]
      })
      const initial=await geometry()
      assert.deepEqual(initial.slice(0,3),['1','none','none'])
      const stable=async()=>assert.deepEqual(await geometry(),initial)
      await option.hover()
      await flat(option)
      if(width===1280)await capture('option-hover')
      await stable()
      await page.mouse.down()
      await stable()
      await page.waitForTimeout(300)
      await flat(option)
      if(width===1280)await capture('option-pressed')
      await stable()
      await page.mouse.up()
      await stable()
      if(mobile)await option.tap()
      else await page.mouse.dblclick(initial[7]+10,initial[8]+10)
      await stable()
      assert.equal(await option.getAttribute('aria-pressed'),'true')
      // Exercise both graded variants on the same real short name / wrapped record.
      for(const state of ['is-correct','is-wrong']){
        await option.evaluate((el,state)=>{el.disabled=true;el.classList.add(state)},state)
        await stable()
        await flat(option)
        await option.evaluate((el,state)=>{el.disabled=false;el.classList.remove(state)},state)
      }
    }
    await click(button('重新开始'))
    await click(button('小丁'))
    assert.ok(await confirm.isDisabled())
    await click(event(5))
    assert.deepEqual(await measure(),size)
    const footer=main.locator('.quiz-footer')
    const bounds=()=>footer.evaluate(el=>[el,el.querySelector('button')].flatMap(item=>{
      const {x,y,width,height}=item.getBoundingClientRect()
      return [x,y,width,height]
    }))
    const baseline=await bounds()
    const checkFooter=async(over=false)=>{
      const current=await bounds()
      assert.equal(current[3],page.viewportSize().height<512?49:57)
      assert(current.slice(0,over?4:8).every((v,i)=>Math.abs(v-baseline[i])<=1),JSON.stringify({baseline,current}))
      assert(await footer.evaluate(el=>[el,...el.querySelectorAll('*')].every(n=>!n.clientWidth||n.scrollWidth<=n.clientWidth+1)))
      if(over)assert.equal(await button('重新开始').count(),0)
    }
    await checkFooter()
    await capture('before-click')
    if(mobile)await confirm.tap()
    else {
      await confirm.hover()
      await flat(confirm)
      await page.mouse.down()
      await confirm.evaluate(async el=>Promise.all(el.getAnimations().map(anim=>anim.finished)))
      await checkFooter()
      await flat(confirm)
      if(width===1280)await capture('primary-pressed')
      await page.mouse.up()
    }
    const incorrect=main.getByText('该记录未同时包含两人')
    await incorrect.waitFor()
    await checkFooter()
    assert.deepEqual(await options.allTextContents(),original)
    assert.equal(await main.locator('button[aria-pressed=true]').count(),2)
    assert.ok(await button('上一步').isDisabled())
    await capture('wrong')
    await resume('links',true)
    await click(event(4))
    await incorrect.waitFor({state:'detached'})
    await checkFooter()
    await capture('after-clear')
    console.log(engine.name(),width,'steady footer',baseline[3])
    if(width===320){
      for(const [w,h] of [[375,812],[568,320]]){
        await page.setViewportSize({width:w,height:h})
        await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
        await click(event(5))
        const low=await bounds()
        assert.equal(low[3],h===320?49:57)
        await click(confirm)
        await incorrect.waitFor()
        assert((await bounds()).every((v,i)=>Math.abs(v-low[i])<=1))
        await capture('wrong-'+w+'-')
        await click(event(4))
        await incorrect.waitFor({state:'detached'})
        assert((await bounds()).every((v,i)=>Math.abs(v-low[i])<=1))
      }
      await page.setViewportSize({width,height:730})
    }
    if(mobile) await click(confirm)
    else await confirm.press('Enter')
    await main.getByText('已走 1 步').waitFor()
    assert.equal(await options.and(main.locator('[aria-pressed=true]')).count(),0)
    assert.deepEqual(await trail.locator('li').allTextContents(),['小戊','小丁'])
    assert.equal(await trail.locator('[aria-current=step]').textContent(),'小丁')
    assert.equal(await details.count(),0)
    assert.equal(await main.getByRole('link',{name:'读原文'}).count(),0)
    await click(event(3))
    await click(button('小丙'))
    await capture('compact')
    await resume('links')
    assert.equal(await main.locator('a, [data-slot=collapsible-content]').count(),0)
    assert.equal(await main.getByText(/参考最短路径/).count(),0)
    assert.equal(await main.locator('button[aria-pressed=true]').count(),2)
    assert(await confirm.isEnabled())
    await click(button('上一步'))
    assert.equal(await details.count(),0)
    await main.getByText('已走 0 步').waitFor()
    await step(5,'小己')
    await main.getByText('已走 1 步').waitFor()
    await click(button('重新开始'))
    await main.getByText('已走 0 步').waitFor()
    await click(button('给出答案'))
    await main.getByText('参考最短路径 · 3 步').waitFor()
    assert.equal(await main.locator('a').count(),0)
    assert.equal(await main.locator('section .quiz-safe-markup').count(),3)
    await checkFooter(true)
    await page.evaluate(()=>{Math.random=()=>0.54})
    await click(button('下一题'))
    await click(button('换一题'))
    await step(4,'小丁')
    await click(button('给出答案'))
    await main.getByText('参考最短路径 · 3 步').waitFor()
    assert.equal(await main.locator('a').count(),0)
    assert.equal(await main.locator('section .quiz-safe-markup').count(),3)
    await checkFooter(true)
    await click(button('下一题'))
    await click(button('换一题'))
    await step(5,'小己')
    await click(button('给出答案'))
    await main.getByText('已走路径与后续答案 · 5 步').waitFor()
    await main.getByText('参考最短路径 · 3 步').waitFor()
    assert.equal(await main.locator('a').count(),0)
    assert.equal(await main.locator('section .quiz-safe-markup').count(),8)
    assert.deepEqual(await main.locator('section > strong, section > div > strong').allTextContents(),
      ['小戊','小丁','小丙','小乙','小戊','小己','小庚','小辛','小甲','小乙'])
    assert.doesNotMatch(await main.innerText(),/抵达终点！/)
    await capture('answer')
    await checkFooter(true)
    await resume('links')
    await click(button('下一题'))
    await click(button('换一题'))
    await step(4,'小丁')
    await step(3,'小丙')
    await step(2,'小乙')
    await main.getByText('你的路径 · 3 步').waitFor()
    assert.equal(await main.getByText('参考最短路径 · 3 步').count(),0)
    assert.equal(await main.locator('a').count(),0)
    assert.equal(await main.locator('section .quiz-safe-markup').count(),3)
    assert.equal(await details.count(),0)
    await main.locator('.record-markup').first().waitFor()
    await checkFooter(true)
    await capture('path')
    const prompt=main.locator('.quiz-question-prompt')
    const previous=await prompt.textContent()
    const top=await main.locator('.quiz-question-card').evaluate(n=>n.getBoundingClientRect().top)
    await click(button('下一题'))
    assert.notEqual(await prompt.textContent(),previous)
    await click(button('换一题'))
    assert.equal(await prompt.textContent(),previous)
    assert.equal(await main.locator('.quiz-question-card').evaluate(n=>n.getBoundingClientRect().top),top)
    assert.ok(await confirm.isDisabled())
    await back()
    await page.evaluate(()=>{Math.random=()=>0})
    deduction=true
    await page.goto(origin+'games/guess/')
    const personGrid=main.getByRole('group',{name:'候选同学'})
    const candidates=personGrid.locator('button.quiz-option')
    const marks=personGrid.locator('button:not(.quiz-option)')
    const questions=main.getByRole('group',{name:'问题'}).locator('button')
    const history=main.getByRole('list',{name:'提问历史'}).locator('li')
    await candidates.first().waitFor()
    assert.equal(await numbers.count(),2)
    assert.deepEqual(await main.locator('.quiz-score span>span').allTextContents(),['提问 0 / 4','猜测 0 / 2'])
    for(const number of await numbers.all()){
      assert.deepEqual(await numberStyle(number),current)
      assert.deepEqual(await numberStyle(number.locator('..')),secondary)
    }
    assert.equal(await main.getByRole('progressbar').count(),0)
    await capture('candidates')
    await desktopViews('guess')
    const total=await candidates.count()
    assert(total>=8&&total<=10)
    const mark=marks.first()
    assert.equal(await page.getByLabel('猜测人物',{exact:true}).count(),0)
    const names=await candidates.allTextContents()
    const submit=button('提交猜测')
    const guessBounds=async()=>{
      const result=[]
      for(const [w,h] of mobile?[[375,812],[568,320],[width,730]]:[[width,860]]){
        if(mobile)await page.setViewportSize({width:w,height:h})
        await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
        const box=await bounds()
        assert.equal(box[3],h===320?49:57)
        assert(await footer.evaluate(el=>el.scrollHeight<=el.clientHeight+1 && el.scrollWidth<=el.clientWidth+1))
        result.push(...box)
      }
      return result
    }
    const normal=await guessBounds()
    const steady=async()=>{
      const now=await guessBounds()
      assert(now.every((v,i)=>Math.abs(v-normal[i])<=1),JSON.stringify({normal,now}))
    }
    await click(candidates.last())
    await click(candidates.last())
    assert(await submit.isDisabled())
    await click(candidates.last())
    await click(candidates.first())
    assert(await submit.isEnabled())
    await click(mark)
    assert(await submit.isDisabled())
    assert(await candidates.first().isDisabled())
    assert.equal(await mark.getAttribute('aria-pressed'),'true')
    if(mobile)await click(mark)
    else await mark.press('Enter')
    assert.equal(await mark.getAttribute('aria-pressed'),'false')
    if(!mobile){
      for(const item of await marks.all())await click(item)
      await main.getByText(/恢复选择/).waitFor()
      assert(await submit.isDisabled())
      for(const item of await marks.all())await click(item)
      assert.deepEqual(await candidates.allTextContents(),names)
    }
    await click(marks.last())
    await pick(0)
    await footer.getByText(/猜错了 · 剩余1次/).waitFor()
    await steady()
    await capture('miss')
    assert(await mark.isDisabled() && await candidates.first().isDisabled())
    assert.equal(await history.count(),0)
    assert.equal(await candidates.count(),total)
    assert.equal(await marks.last().getAttribute('aria-pressed'),'true')
    assert.equal(await mark.getAttribute('aria-pressed'),'false')
    const metrics=()=>questions.evaluateAll(nodes=>nodes.map(el=>{
      const {fontWeight,lineHeight,scale,translate,transform}=getComputedStyle(el)
      const rect=el.getBoundingClientRect()
      return [rect.x,el.offsetTop,rect.width,rect.height,fontWeight,lineHeight,scale,translate,transform]
    }))
    assert((await questions.locator('strong').allTextContents()).every(s=>s===''))
    const before=await metrics()
    for(let n=0;n<4;n++){
      if(!mobile && !n)await questions.nth(n).press('Enter')
      else await click(questions.nth(n))
      assert.deepEqual(await metrics(),before)
      assert.equal(await questions.nth(n).evaluate(el=>getComputedStyle(el).opacity),'1')
      assert(await questions.nth(n).isDisabled())
      assert.equal(await history.count(),n+1)
      assert.match(await history.nth(n).locator('strong').innerText(),/^[1-4] (是|否)$/)
      const gap=await questions.nth(n).evaluate(el=>el.lastElementChild.getBoundingClientRect().left-el.firstElementChild.getBoundingClientRect().right)
      assert(gap>=8 && gap<=16)
    }
    assert.equal(await main.locator('fieldset[aria-label=问题] button:enabled').count(),0)
    assert.doesNotMatch(await main.innerText(),/读原文|未猜中|揭晓|□□|小藏/)
    await capture('guess')
    await click(candidates.nth(2))
    await resume('guess',true)
    await pick(total-2)
    await main.getByText(/猜测机会已用完/).waitFor()
    await steady()
    await capture('loss')
    await resume('guess')
    await click(button('下一题'))
    await click(questions.first())
    await click(mark)
    await click(button('换一题'))
    assert.equal(await history.count(),0)
    assert.equal(await main.locator('button[aria-pressed=true]').count(),0)
    await pick(1)
    await main.getByText(/猜中了/).waitFor()
    await steady()
    assert.equal(await button('重新开始').count(),0)
    assert.ok(await main.locator('a[href*="person?id="]').count())
    assert.equal(hiddenReads,0)
    await visit(originalLink,'[id^=record-]')
    await visit(main.locator('a[href*="person?id="]').first(),'#page-content h1')
    await back()
    await page.evaluate(()=>window.dispatchEvent(new StorageEvent('storage',{key:'classRecord:businessVersion',newValue:'7'})))
    await game('guess')
    await main.getByText('提问 0 / 4').waitFor()
    deduction=false
    full=true
    await page.goto(origin+'games/links/?full')
    await main.getByRole('button',{name:/受限事件/}).waitFor()
    await click(main.getByRole('button',{name:/受限事件/}))
    fullVersion='3'
    await page.evaluate(()=>window.dispatchEvent(new Event('online')))
    await main.locator('button[aria-pressed=true]').waitFor({state:'detached'})
    await click(main.getByRole('button',{name:/受限事件/}))
    await page.evaluate(()=>{Math.random=()=>0})
    full=false
    await page.evaluate(()=>window.dispatchEvent(new Event('online')))
    await main.getByRole('button',{name:/受限事件/}).waitFor({state:'detached'})
    await event(1).waitFor()
    assert.equal(await main.locator('button[aria-pressed=true]').count(),0)
    await capture('links-cleared')
    full=true
    deduction=true
    const reads=hiddenReads
    await page.goto(origin+'games/guess/?full')
    await click(questions.first())
    assert(hiddenReads>reads)
    assert.equal(await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage]).includes('受限事件')),false)
    await click(button('结束本局'))
    await main.getByText(/本局结束/).waitFor()
    assert.equal(await button('重新开始').count(),0)
    await click(button('下一题'))
    await click(questions.first())
    full=false
    await page.evaluate(()=>window.dispatchEvent(new Event('online')))
    await main.getByText('提问 0 / 4').waitFor()
    assert.doesNotMatch(await main.innerText(),/小藏|受限事件/)
    await capture('cleared')
    await click(questions.first())
    valid=false
    await page.evaluate(()=>window.dispatchEvent(new Event('online')))
    await page.locator('#invite-code').waitFor()
    assert.equal(await candidates.count(),0)
    assert.deepEqual(errors,[])
    console.log(engine.name(),width,'navigation, paths, four questions, two guesses, scope change, revocation passed')
  } finally {await ctx.close()}
 }
} finally {await browser.close();await site.close()}
