import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { annotationFixture } from './test-annotations.mjs'

// The browser sends actual SDK calls. Execute the migration's RPCs in PostgreSQL
// with the supplied invitation header; only the HTTP transport is substituted.
export async function testAnnotationBrowser(browser, origin) {
  const { db, rpc, manage, id, normal, admin, person, hidden, message, supplement } = await annotationFixture()
  const records = (await db.query('select archive_id,hidden,content,chapter,source_kind from class_records')).rows
  const main=records.find(row=>row.archive_id===id)
  Object.assign(main,{author:'fixture',record_date:'2025-06-09'})
  const otherPerson = randomUUID()
  const draft = '<img src=x onerror=alert(1)>\n[[record:'+hidden+'|引用]]'+'长文'.repeat(500)
  try {
    for (const width of [1280,320]) {
      const mobile = width===320
      const ctx = await browser.newContext({ viewport:{width,height:780},hasTouch:mobile,reducedMotion:mobile?'reduce':'no-preference' })
      let loseResponse = !mobile, reads=0, counts=0, submissions=0, failRead=false, hold
      const token=mobile?admin:normal
      const attempts=[]
      const published=await rpc(token,'submit_class_annotation',{wanted:message,include_hidden:false,request_id:randomUUID(),
        body:'箴言补记',signature:'anonymous',person_id:null,nickname:null})
      await manage('approve',{id:published})
      try {
        await ctx.addInitScript(token=>{
          const t=new Date().toISOString()
          localStorage.setItem('classRecord:inviteAccess',JSON.stringify({type:'invite',token:sessionStorage.getItem('fixtureGrant')||token,authorizedAt:t}))
          localStorage.setItem('classRecord:lastVisitAt',t)
        },token)
        await ctx.route('https://api.github.com/**',r=>r.fulfill({json:{stargazers_count:0}}))
        await ctx.route('https://*.supabase.co/**',async route=>{
          const req=route.request(), url=new URL(req.url()), key=url.pathname.split('/').pop()
          const headers={'access-control-allow-origin':'*','access-control-allow-headers':'*','content-type':'application/json'}
          const send=(value,status=200)=>route.fulfill({headers,status,body:JSON.stringify(value)})
          if(req.method()==='OPTIONS') return route.fulfill({headers,status:204})
          if(key==='class_archive_records') { reads++; return send(records.filter(r=>!r.hidden)) }
          if(key==='class_page_messages') return send([{archive_id:message,page:'01',content:'箴言正文',annotation:'页边原注'}])
          if(key==='class_archive_supplements') return send([{archive_id:supplement,page:'01',event_date:'2025-06-09',content:'补充正文',visible_order:1}])
          if(key==='class_people') return send([{archive_id:person,id:'fixture',name:'测试人物'},{archive_id:otherPerson,id:'other',name:'测试同学'}])
          if(!['get_class_annotations','submit_class_annotation','refresh_invite_access','get_class_data_version'].includes(key)) return send([])
          const params=req.postDataJSON() || {}
          if(key==='get_class_annotations' && !params.wanted && ++counts===1) return send({code:'offline'},400)
          if(key==='submit_class_annotation') { submissions++; attempts.push(params.request_id) }
          assert.ok(!params.include_hidden)
          let result
          try {
            result=await rpc(req.headers()['x-class-record-access'],key,params)
          } catch (error) {
            return send({code:error.code},403)
          }
          if(key==='submit_class_annotation' && loseResponse) {
            loseResponse=false
            return send({code:'fixture'},500)
          }
          if(key==='get_class_annotations' && params.wanted) {
            if(failRead) { failRead=false; return send({code:'fixture'},500) }
            if(hold) await hold.promise
          }
          return send(result)
        })
        const page=await ctx.newPage()
        page.setDefaultTimeout(8000)
        const card=page.locator('#record-'+id)
        const button=name=>page.getByRole('button',{name,exact:true})
        const add=button('撰写集注')
        const expand=card.getByRole('button',{name:/^集注/})
        const text=page.getByLabel('集注正文')
        const dialog=page.getByRole('dialog',{name:'撰写集注'})
        await page.goto(origin+'records')
        await add.waitFor()
        const original=await card.elementHandle()
        assert.equal(await add.count(),1)
        assert.ok(await add.evaluate(el=>el.closest('.app-topbar')!==null))
        assert.equal(await card.locator('.record-body button,.record-body [data-slot=collapsible]').count(),0)
        assert.equal(await button('添加集注').count(),0)
        const annotated=page.locator('#record-'+message)
        const originalNote=annotated.getByRole('button',{name:'原注'})
        await originalNote.click()
        await annotated.getByText('页边原注').waitFor()
        assert.equal(await annotated.locator('article').count(),0)
        await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
        await annotated.getByText('集注 · 1',{exact:true}).waitFor()
        await annotated.getByText('箴言补记').waitFor()
        assert.deepEqual(await annotated.locator('h4').evaluateAll(nodes=>nodes.map(el=>el.firstChild.textContent)),['原注','第 1 则'])
        await manage('withdraw',{id:published})
        await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
        await originalNote.waitFor()
        assert.equal(await annotated.locator('article').count(),0)
        await originalNote.click()
        const search=dialog.getByLabel('搜索原记录')
        const choose=dialog.getByRole('button',{name:/合成原文/})
        const change=button('更换记录')
        await page.evaluate(()=>window.scrollTo(0,document.documentElement.scrollHeight))
        const top=await page.evaluate(()=>scrollY)
        if(mobile) await add.tap()
        else { await add.focus(); await page.keyboard.press('Enter') }
        await choose.waitFor()
        if(process.env.ANNOTATION_SHOTS) await page.screenshot({path:process.env.ANNOTATION_SHOTS+'/picker'+width+'.png',animations:'disabled'})
        assert.equal(await dialog.getByRole('listitem').count(),3)
        await search.fill('2025-06-09')
        assert.equal(await dialog.getByRole('listitem').count(),2)
        assert.equal(await dialog.getByText(/同日第/).count(),2)
        await search.fill('测试人物')
        await choose.waitFor()
        await search.fill('合成私藏')
        await dialog.getByText('没有匹配的记录').waitFor()
        await search.fill(origin+'records#record-'+hidden)
        assert.equal(await dialog.getByRole('listitem').count(),0)
        await search.fill(origin+'records#record-'+id)
        assert.equal(await dialog.getByRole('listitem').count(),1)
        if(mobile) await choose.tap()
        else {await choose.focus();await page.keyboard.press('Enter')}
        await text.fill('换目标时保留')
        for(const content of ['箴言正文','补充正文','合成原文']){
          await change.click()
          await search.fill(content)
          await dialog.getByRole('listitem').getByRole('button').click()
          await button('确认更换').click()
          assert.equal(await text.inputValue(),'换目标时保留')
        }
        await text.fill('超'.repeat(2001))
        assert.ok(await button('提交集注').isDisabled())
        await text.fill(mobile?'另一位同学':draft)
        await page.keyboard.press('Escape')
        await page.getByRole('alertdialog').waitFor()
        await button('继续撰写').click()
        const stored=()=>page.evaluate(()=>Object.entries(localStorage).filter(([key])=>key.startsWith('classRecord:annotationDraft:')))
        const member=page.getByLabel('选择本人',{exact:true})
        const filter=page.getByLabel('搜索班级成员')
        await page.getByRole('radio',{name:'班级人物'}).click()
        await member.click()
        await filter.fill('试')
        assert.equal(await page.getByRole('option').count(),2)
        await filter.fill('无匹配姓名')
        await page.getByText('没有匹配的班级成员').waitFor()
        await filter.fill('')
        assert.equal(await page.getByRole('option').count(),2)
        await filter.fill('物')
        const option=page.getByRole('option',{name:'测试人物'})
        await option.waitFor()
        if(process.env.ANNOTATION_SHOTS) await page.screenshot({path:process.env.ANNOTATION_SHOTS+'/member'+width+'.png',animations:'disabled'})
        if(mobile) await option.tap()
        else {await filter.focus();await page.keyboard.press('ArrowDown');await page.keyboard.press('Enter')}
        await filter.waitFor({state:'detached'})
        await member.filter({hasText:'测试人物'}).waitFor()
        await member.click()
        await filter.fill('同')
        await page.keyboard.press('Escape')
        await filter.waitFor({state:'hidden'})
        assert.match(await member.innerText(),/测试人物/)
        assert.equal(JSON.parse((await stored())[0][1]).person,person)
        if(!mobile) {
          await page.getByRole('radio',{name:'昵称'}).click()
          await page.getByRole('textbox',{name:'昵称'}).fill('同桌')
        }
        await dialog.getByText('草稿已保存').waitFor()
        const snapshot=await stored()
        assert.equal(snapshot.length,1)
        assert.equal(JSON.stringify(snapshot).includes(token),false)
        assert.equal(JSON.parse(snapshot[0][1]).id,id)
        await page.keyboard.press('Escape')
        await button('保留草稿并关闭').click()
        await dialog.waitFor({state:'detached'})
        await add.click()
        await button('恢复草稿').click()
        assert.equal(await text.inputValue(),mobile?'另一位同学':draft)
        if(mobile) assert.match(await member.innerText(),/测试人物/)
        else assert.equal(await page.getByRole('textbox',{name:'昵称'}).inputValue(),'同桌')
        assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth && el.getBoundingClientRect().bottom<=innerHeight))
        await page.getByRole('alertdialog').waitFor({state:'detached'})
        if(process.env.ANNOTATION_SHOTS) await page.screenshot({path:process.env.ANNOTATION_SHOTS+'/editor'+width+'.png',animations:'disabled'})
        await button('提交集注').evaluate(el=>{el.click();el.click()})
        if(!mobile) {
          await dialog.getByRole('alert').waitFor()
          assert.equal(await text.inputValue(),draft)
          await button('提交集注').click()
        }
        await page.getByText('已提交，等待审核').waitFor()
        assert.equal((await stored()).length,0)
        assert.equal(submissions,mobile?1:2)
        assert.equal(await page.evaluate(()=>scrollY),top)
        assert.ok(await original.evaluate(el=>el.isConnected))
        assert.equal(await expand.count(),0)
        const pending=await manage('list',{status:'pending'})
        assert.equal(pending.length,1)
        assert.equal(pending[0].archive_id,id)
        assert.equal(pending[0].byline,mobile?'测试人物':'同桌')
        await manage('approve',{id:pending[0].id})
        const another=await rpc(token,'submit_class_annotation',{wanted:id,include_hidden:false,request_id:randomUUID(),
          body:'另一个角度',signature:'anonymous',person_id:null,nickname:null})
        await manage('approve',{id:another})
        await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
        await card.getByText('集注 · 2',{exact:true}).waitFor()
        failRead=true
        await expand.click()
        await button('重试').click()
        const rows=card.locator('article')
        await rows.nth(1).waitFor()
        assert.equal(await rows.count(),2)
        assert.equal(await rows.first().locator('p').textContent(),mobile?'另一位同学':draft)
        assert.equal(await rows.locator('img,a,script').count(),0)
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
        assert.ok(await original.evaluate(el=>el.isConnected))
        assert.equal(reads,1)
        assert.ok(counts<=6)
        await page.waitForFunction(()=>{
          const panel=document.querySelector('section[aria-label="集注"]').parentElement
          return panel.clientHeight+1>=panel.scrollHeight
        })
        if(process.env.ANNOTATION_SHOTS) await page.screenshot({path:process.env.ANNOTATION_SHOTS+'/notes'+width+'.png',animations:'disabled'})
        for (const note of [another,pending[0].id]) await manage('withdraw',{id:note})
        await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
        await expand.waitFor({state:'detached'})
        await add.click()
        await choose.click()
        await text.fill('刷新后保留')
        await dialog.getByText('草稿已保存').waitFor()
        if(!mobile) {
          await page.evaluate(value=>sessionStorage.setItem('fixtureGrant',value),admin)
          await page.reload()
          await add.click()
          await choose.waitFor()
          assert.equal(await button('恢复草稿').count(),0)
          await page.evaluate(()=>sessionStorage.removeItem('fixtureGrant'))
        }
        await page.reload()
        await add.click()
        await button('恢复草稿').click()
        assert.equal(await text.inputValue(),'刷新后保留')
        await page.keyboard.press('Escape')
        await button('放弃').click()
        await dialog.waitFor({state:'detached'})
        assert.equal((await stored()).length,0)
        await add.click()
        await choose.click()
        await text.fill('不可见记录的草稿')
        await page.keyboard.press('Escape')
        await button('保留草稿并关闭').click()
        await dialog.waitFor({state:'detached'})
        await page.evaluate(([key,data,hidden])=>localStorage.setItem(key,JSON.stringify({...JSON.parse(data),id:hidden})),[...(await stored())[0],hidden])
        await add.click()
        await button('恢复草稿').click()
        await dialog.getByText('原记录已不可访问，草稿已清除。').waitFor()
        assert.equal((await stored()).length,0)
        await choose.click()
        await text.fill('保留后放弃')
        await page.keyboard.press('Escape')
        await button('保留草稿并关闭').click()
        await dialog.waitFor({state:'detached'})
        await add.click()
        await button('放弃草稿').click()
        await button('放弃').click()
        await choose.waitFor()
        assert.equal((await stored()).length,0)
        await choose.click()
        if(mobile) {
          await page.evaluate(()=>{
            const write=Storage.prototype.setItem
            Storage.prototype.setItem=function(key,value){
              if(key.startsWith('classRecord:annotationDraft:')) throw new DOMException('QuotaExceededError')
              return write.call(this,key,value)
            }
            window.unblockDraft=()=>{Storage.prototype.setItem=write}
          })
        } else loseResponse=true
        await text.fill('撤权前的集注')
        if(mobile){
          await dialog.getByText('草稿未保存').waitFor()
          assert.equal(await dialog.getByText('草稿已保存').count(),0)
        }
        await button('提交集注').click()
        if(!mobile){
          await dialog.getByRole('alert').waitFor()
          const retry=JSON.parse((await stored())[0][1]).requestId
          assert.equal(retry,attempts.at(-1))
          await page.reload()
          await add.click()
          await button('恢复草稿').click()
          await button('提交集注').click()
          await page.getByText('已提交，等待审核').waitFor()
          assert.equal(attempts.at(-1),retry)
        } else await page.evaluate(()=>window.unblockDraft())
        await page.getByText('已提交，等待审核').waitFor()
        assert.equal((await stored()).length,0)
        const remaining=await manage('list',{status:'pending'})
        assert.equal(remaining.length,1)
        const [anonymous]=remaining
        assert.equal(anonymous.byline,'佚名')
        await manage('approve',{id:anonymous.id})
        await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
        await expand.waitFor()
        hold=Promise.withResolvers()
        await expand.click()
        await card.getByText('正在读取集注…').waitFor()
        await add.click()
        await choose.click()
        await text.fill('未提交的私有草稿')
        await db.query('update invite_access_sessions set revoked_at=now() where token_hash=hash_invite_secret($1)',[token])
        await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
        await dialog.waitFor({state:'hidden'})
        hold.resolve()
        await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
        assert.ok(await add.isDisabled())
        await manage('withdraw',{id:anonymous.id})
        assert.equal(await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage]).includes('未提交的私有草稿')),false)
        assert.equal(await rows.count(),0)
      } finally { hold?.resolve(); await ctx.close() }
    }
    console.log('Annotation browser and database round trips passed.')
  } finally {await db.close()}
}
