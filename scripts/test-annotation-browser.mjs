import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { annotationFixture } from './test-annotations.mjs'

// The browser sends actual SDK calls. Execute the migration's RPCs in PostgreSQL
// with the supplied invitation header; only the HTTP transport is substituted.
export async function testAnnotationBrowser(browser, origin) {
  const { db, rpc, manage, id, normal, admin, person, hidden } = await annotationFixture()
  const records = (await db.query('select archive_id,hidden,content,chapter,source_kind from class_records')).rows
  const draft = '<img src=x onerror=alert(1)>\n[[record:'+hidden+'|引用]]'+'长文'.repeat(500)
  try {
    for (const width of [1280,320]) {
      const mobile = width===320
      const ctx = await browser.newContext({ viewport:{width,height:780},hasTouch:mobile,reducedMotion:mobile?'reduce':'no-preference' })
      let loseResponse = !mobile, reads=0, counts=0, submissions=0, failRead=false, hold
      const token=mobile?admin:normal
      try {
        await ctx.addInitScript(token=>{
          const t=new Date().toISOString()
          localStorage.setItem('classRecord:inviteAccess',JSON.stringify({type:'invite',token,authorizedAt:t}))
          localStorage.setItem('classRecord:lastVisitAt',t)
        },token)
        await ctx.route('https://api.github.com/**',r=>r.fulfill({json:{stargazers_count:0}}))
        await ctx.route('https://*.supabase.co/**',async route=>{
          const req=route.request(), url=new URL(req.url()), key=url.pathname.split('/').pop()
          const headers={'access-control-allow-origin':'*','access-control-allow-headers':'*','content-type':'application/json'}
          const send=(value,status=200)=>route.fulfill({headers,status,body:JSON.stringify(value)})
          if(req.method()==='OPTIONS') return route.fulfill({headers,status:204})
          if(key==='class_archive_records') { reads++; return send(records.filter(r=>!r.hidden)) }
          if(key==='class_people') return send([{archive_id:person,id:'fixture',name:'测试人物'}])
          if(!['get_class_annotations','submit_class_annotation','refresh_invite_access','get_class_data_version'].includes(key)) return send([])
          const params=req.postDataJSON() || {}
          if(key==='get_class_annotations' && !params.wanted) counts++
          if(key==='submit_class_annotation') submissions++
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
        const add=card.getByRole('button',{name:'添加集注'})
        const expand=card.getByRole('button',{name:/^集注/})
        const text=page.getByLabel('集注正文')
        const dialog=page.getByRole('dialog',{name:'添加集注'})
        await page.goto(origin+'records')
        await add.waitFor()
        const original=await card.elementHandle()
        await add.scrollIntoViewIfNeeded()
        const top=await page.evaluate(()=>scrollY)
        if(mobile) await add.tap()
        else { await add.focus(); await page.keyboard.press('Enter') }
        await text.fill('超'.repeat(2001))
        assert.ok(await button('提交集注').isDisabled())
        await text.fill(mobile?'另一位同学':draft)
        await page.keyboard.press('Escape')
        await page.getByRole('alertdialog').waitFor()
        await button('继续撰写').click()
        if(mobile) {
          await page.getByRole('radio',{name:'班级人物'}).tap()
          await page.getByRole('combobox',{name:'选择本人'}).tap()
          await page.getByRole('option',{name:'测试人物'}).tap()
        } else {
          await page.getByRole('radio',{name:'昵称'}).click()
          await page.getByRole('textbox',{name:'昵称'}).fill('同桌')
        }
        assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth && el.getBoundingClientRect().bottom<=innerHeight))
        await page.getByRole('alertdialog').waitFor({state:'detached'})
        if(process.env.ANNOTATION_SHOTS) await page.screenshot({path:process.env.ANNOTATION_SHOTS+'/editor'+width+'.png',animations:'disabled'})
        await button('提交集注').evaluate(el=>{el.click();el.click()})
        if(!mobile) {
          await dialog.getByRole('alert').waitFor()
          assert.equal(await text.inputValue(),draft)
          await button('提交集注').click()
        }
        await card.getByText('已提交，等待审核').waitFor()
        assert.equal(submissions,mobile?1:2)
        assert.equal(await page.evaluate(()=>scrollY),top)
        assert.ok(await original.evaluate(el=>el.isConnected))
        assert.equal(await expand.innerText(),'集注')
        const pending=await manage('list',{status:'pending'})
        assert.equal(pending.length,1)
        assert.equal(pending[0].byline,mobile?'测试人物':'同桌')
        await manage('approve',{id:pending[0].id})
        const another=await rpc(normal,'submit_class_annotation',{wanted:id,include_hidden:false,request_id:randomUUID(),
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
        assert.ok(counts<=3)
        await page.waitForFunction(()=>{
          const panel=document.querySelector('section[aria-label="集注"]').parentElement
          return panel.clientHeight+1>=panel.scrollHeight
        })
        if(process.env.ANNOTATION_SHOTS) await page.screenshot({path:process.env.ANNOTATION_SHOTS+'/notes'+width+'.png',animations:'disabled'})
        for (const note of [another,pending[0].id]) await manage('withdraw',{id:note})
        await expand.click()
        await expand.click()
        await card.getByText('尚无已发表的集注。').waitFor()
        await expand.click()
        await add.click()
        await text.fill('撤权前的集注')
        await button('提交集注').click()
        await card.getByText('已提交，等待审核').waitFor()
        const [anonymous]=await manage('list',{status:'pending'})
        assert.equal(anonymous.byline,'佚名')
        await manage('approve',{id:anonymous.id})
        hold=Promise.withResolvers()
        await expand.click()
        await card.getByText('正在读取集注…').waitFor()
        await add.click()
        await text.fill('未提交的私有草稿')
        if(mobile) {
          await db.query('update invite_access_sessions set revoked_at=now() where token_hash=hash_invite_secret($1)',[token])
          await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
        } else {
          await page.evaluate(()=>window.dispatchEvent(new Event('classrecordcacheclearing')))
        }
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
