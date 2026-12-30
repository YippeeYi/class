import {testAnnotationBrowser} from './test-annotation-browser.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import {preview} from 'vite'
import {chromium} from 'playwright'
import {findSystemChromium} from './layout/browser-runtime.mjs'
import {sampleFilm} from './sample/film.mjs'
const root=path.resolve('frontend')
const site=await preview({root,configFile:path.join(root,'vite.config.ts'),logLevel:'error',preview:{host:'127.0.0.1',port:0}})
const origin=site.resolvedUrls.local[0]
const browser=await chromium.launch({headless:true,executablePath:await findSystemChromium()})
const fixtureVideo = process.env.CLASS_ARCHIVE_VIDEO_FIXTURE
  ? await fs.readFile(process.env.CLASS_ARCHIVE_VIDEO_FIXTURE)
  : await sampleFilm(browser)
const seq=['qi','baishi','huaxia'].join('')
const id=i=>'a3b6bbb8-6318-41ad-98f1-'+String(i).padStart(12,'0')
const records=[0,1,2,3].map(i=>({archive_id:id(i),file_name:i===0?'2001-01-01-01.json':id(i)+'.json',record_id:i===0?'R001':id(i),
  visible_order:i,chapter:i%2?'continuation':'main',source_kind:i===0?'paper':'digital',record_kind:'entry',
  record_date:i===0?'2001-01-01':i===1?'2031-04':i===3?'2099-07':null,author:'fixture',
  content:'正文 [[person:fixture|测试人物]]'+(i===1?' [[record:'+id(0)+'|回看纸本]]':'')+(i===2?' [[quote:fixture-hidden|隐藏名言夹具]] [[record:'+id(1)+'|跨篇跳转]]':'')+(i===3 && fixtureVideo?' [[video:hidden/fixture.mp4]]':''),
  title:['纸本夹具','续篇测试','受限正篇夹具','受限续篇夹具'][i],hidden:i>=2,
  attachments:i===3?[{file:'hidden/data/attachments/fixture.svg',name:'续篇附件'+'x'.repeat(70)+'.svg'}]:[]}))
const data={class_people:[{id:'fixture',archive_id:id(30),name:'测试人物',aliases:[],role:'student'}],class_materials:[],class_credits_page:null,
  class_record_pages:[{page:'01',hidden:false,image_path:'images/record-pages/fixture.jpeg',start_file:null,end_file:null}],class_page_messages:[],class_archive_supplements:[]}
const counts=[]
const fixtureImage='<svg xmlns="http://www.w3.org/2000/svg" width="80" height="120"><rect width="80" height="120" fill="#588"/></svg>'
const fixturePreview=fixtureImage.replaceAll('"80"','"40"').replaceAll('"120"','"60"')
const ordinary=[]
try {
  await testAnnotationBrowser(browser,origin)
  for(const [admin,width,extra] of [[false,390,false],[false,390,true],[false,1280,true],[true,1280,true],[true,390,true]]) {
    let valid=true
    let adminRole=admin
    let hiddenReads=0
    let fullChecks=0
    let checks=0
    let videoRanges=0
    let pendingVerification
    let fullVersion='2'
    let testDatePrecision=false
    let noContinuation=false
    let expanded=false
    const offsets=[]
    const ctx=await browser.newContext({viewport:{width,height:850},hasTouch:width<768,reducedMotion:'reduce'})
    try {
      await ctx.addInitScript(({admin})=>{
        const t=new Date().toISOString()
        if(!localStorage.getItem('classRecord:inviteAccess')) localStorage.setItem('classRecord:inviteAccess',JSON.stringify({type:'invite',token:admin?'test-admin':'test-invite',authorizedAt:t}))
        localStorage.setItem('classRecord:lastVisitAt',t)
      },{admin})
      await ctx.route('https://*.supabase.co/**',async route=>{
        const req=route.request(),url=new URL(req.url()),key=url.pathname.split('/').pop()
        const headers={'access-control-allow-origin':'*','access-control-allow-headers':'*','content-type':'application/json'}
        if(req.method()==='OPTIONS') return route.fulfill({status:204,headers})
        const send=value=>route.fulfill({headers,body:JSON.stringify(value)})
        if(key==='refresh_invite_access') return send(valid)
        if(key==='has_class_record_admin_access') { checks++; return send(valid&&adminRole) }
        if(key==='get_class_annotations') {
          const {wanted,include_hidden}=req.postDataJSON()
          assert.ok(!include_hidden || admin)
          if(expanded && !wanted) return send(Object.fromEntries(Array.from({length:507},(_,i)=>[id(1000+i),0])))
          return send(wanted ? [{id:id(31),body:'已发表的补记',byline:'佚名',published_at:'2026-01-01T00:00:00Z'}] :
            Object.fromEntries(records.filter(r=>!r.hidden || include_hidden).map(r=>[r.archive_id,Number(r.archive_id===id(3))])))
        }
        if(key==='get_class_data_version') {
          return send(expanded?'5':noContinuation?'4':testDatePrecision?'3':'1')
        }
        if(key==='get_class_full_version') {
          fullChecks++
          if (pendingVerification) await pendingVerification.promise
          return send(valid&&adminRole?fullVersion:null).catch(error=>{
            if (!req.failure()) throw error
          })
        }
        if(key==='get_class_media_location') return send(null)
        if(key==='get_class_scan_preview') return send(valid&&adminRole?'images/record-pages/previews/fixture.jpeg':null)
        if(key==='archive-media') {
          assert.ok(!req.url().includes('test-admin'))
          if (!valid || !adminRole || req.headers()['x-class-record-access']!=='test-admin') return route.fulfill({status:404,headers})
          if (fixtureVideo && url.searchParams.get('asset')?.endsWith('/fixture.mp4')) {
            const range = req.headers().range?.match(/^bytes=(\d+)-(\d*)$/)
            const start = range ? Number(range[1]) : 0
            const end = range?.[2] ? Math.min(Number(range[2]), fixtureVideo.length - 1) : fixtureVideo.length - 1
            const bytes = fixtureVideo.subarray(start, end + 1)
            if (range) videoRanges++
            return route.fulfill({
              status: range ? 206 : 200,
              headers: {
                ...headers, 'content-type':'video/mp4', 'cache-control':'private, no-store',
                'access-control-expose-headers':'Content-Length, Content-Range, Accept-Ranges',
                'accept-ranges':'bytes', 'content-length':String(bytes.length),
                ...(range ? {'content-range':`bytes ${start}-${end}/${fixtureVideo.length}`} : {}),
              },
              body: bytes,
            })
          }
          const preview=url.searchParams.get('asset')?.startsWith('images/record-pages/previews/')
          return route.fulfill({headers:{...headers,'content-type':'image/svg+xml','cache-control':'private, no-store'},body:preview?fixturePreview:fixtureImage})
        }
        if(key==='resolve_class_archive_file') {
          const {wanted, include_hidden}=req.postDataJSON()
          return send(valid&&adminRole&&include_hidden&&wanted==='2001-01-01-01.json'?id(0):null)
        }
        if(key==='get_class_paper_members') return send([{entity_id:id(0),page:'01',role:'start',position:1},{entity_id:id(0),page:'02',role:'end',position:1}])
        if(key==='class_record_pages') return send(valid&&adminRole?[...data.class_record_pages,{...data.class_record_pages[0],page:'02',image_path:'images/record-pages/fixture2.jpeg'}]:[])
        if(key==='class_archive_records') {
          const hidden=url.searchParams.get('hidden')==='eq.true'
          if(hidden) hiddenReads++
          if (expanded && !hidden) {
            const offset=Number(url.searchParams.get('offset') || 0)
            const limit=Number(url.searchParams.get('limit') || 500)
            offsets.push(offset)
            return send(Array.from({length:Math.min(limit,507-offset)}, (_,index)=>{
              const i=offset+index
              return {...records[1],archive_id:id(1000+i),record_date:String(2100+Math.floor(i/5)),
                visible_order:(i%5)+1,title:'',content:'本机分页样例 '+i}
            }))
          }
          const visibleRecords = testDatePrecision ? [...records,...['2031','2031-04-12','2032','2033-02',null].map((date,index)=>({
            ...records[1],archive_id:id(10+index),record_date:date,title:'日期精度夹具 '+index,
            content:'正文 [[person:fixture|测试人物]]'+(index===1?' [[quote:fixture-new|续篇原话，[[person:fixture|同伴]]还记得。]]':''),
            written_date:index===1?'2034-05-01':null,
          }))] : records
          return send(visibleRecords.filter(r=>valid && r.hidden===hidden && (!hidden||(adminRole&&extra)) && (!noContinuation||r.chapter==='main'||hidden)))
        }
        return send(data[key] || [])
      })
      await ctx.route('https://api.github.com/**',r=>r.fulfill({json:{stargazers_count:0}}))
      const page=await ctx.newPage()
      page.setDefaultTimeout(10000)
      const tab=name=>page.getByRole('tab',{name,exact:true})
      const button=name=>page.getByRole('button',{name,exact:true})
      const record=i=>page.locator('#record-'+id(i))
      const select=async(name,label)=>{
        await page.getByRole('combobox',{name}).click()
        await page.getByRole('option',{name:label,exact:true}).click()
      }
      const located=async index=>{
        await page.waitForFunction(hash=>location.hash===hash,'#record-'+id(index))
        await record(index).waitFor()
      }
      const fits=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),page.url())
      const goBack=async()=>page.getByRole('group',{name:'记录跳转操作'}).getByRole('button',{name:'返回'}).click()
      await page.goto(origin+'records')
      await page.evaluate(() => {
        window.fixtureKeys = []
        window.addEventListener('keydown', event => window.fixtureKeys.push([event.key, event.target.tagName]), true)
      })
      const count=n=>page.waitForFunction(n=>document.querySelectorAll('main .record-surface').length===n,n).catch(async error=>{
        throw new Error(JSON.stringify({admin,width,checks,hiddenReads, state:await page.evaluate(() => ({
          keys:window.fixtureKeys, route:location.href, count:document.querySelectorAll('main .record-surface').length,
          full:!!document.querySelector('.record-view-controls'), focused:document.activeElement?.tagName, input:document.querySelector('[aria-label^="搜索记录正文"]')?.value,
        }))}), {cause:error})
      })
      await count(2)
      const compose=page.getByRole('button',{name:'撰写集注'})
      const editor=page.getByRole('dialog',{name:'撰写集注'})
      const pick=editor.getByLabel('搜索原记录')
      await compose.click()
      await pick.fill('受限')
      await editor.getByText('没有匹配的记录').waitFor()
      await page.keyboard.press('Escape')
      await editor.waitFor({state:'detached'})
      const search = page.getByLabel('搜索记录正文')
      await search.focus()
      await page.keyboard.type(seq)
      await search.fill('')
      await count(2)
      await search.blur()
      const before=checks
      await page.keyboard.type(seq)
      assert.equal(checks,before,'the records page must ignore the guide shortcut')
      const go=async section=>{
        if(width<768) await button('切换侧栏').click()
        await page.locator('.app-sidebar-navigation a[href$="/'+section+'"]').click()
      }
      const enter=async()=>{
        await go('guide')
        await page.locator('.guide-history').waitFor()
        const controls = () => page.locator('.guide-volume,.guide-action,.guide-tip,.guide-privacy').evaluateAll(nodes =>
          nodes.map(node => {
            const {x,y,width,height}=node.getBoundingClientRect()
            return [x,y+scrollY,width,height]
          }))
        const before=await controls()
        const verified=page.waitForResponse(r=>r.url().endsWith('/rpc/has_class_record_admin_access'))
        await page.keyboard.type('qibax'+seq.toUpperCase())
        await verified
        if(admin) {
          await page.getByText('已进入隐藏模式',{exact:true}).waitFor()
          await fits()
          assert.deepEqual(await controls(),before,'scope must not displace existing guide controls')
          assert.ok(await page.locator('.guide-scope').evaluate(el=>{
            const r=el.getBoundingClientRect()
            return r.left>=0 && r.right<=innerWidth && [...document.querySelectorAll('.guide-volume,.guide-action,.guide-tip [data-guide-info] > div,.guide-privacy')].every(node=>{
              const b=node.getBoundingClientRect()
              return b.right<=r.left || b.bottom<=r.top || b.top>=r.bottom
            })
          }))
        } else assert.equal(await page.locator('.guide-scope').count(),0)
        await go('records')
      }
      await enter()
      if(admin) {
        await count(4)
        if (fixtureVideo && width===1280) {
          const video=page.locator('main video')
          await video.scrollIntoViewIfNeeded()
          await page.waitForFunction(() => document.querySelector('main video')?.readyState>=2)
          const position=await video.evaluate(async media=>{
            const response=await fetch(media.currentSrc, {headers:{Range:'bytes=0-1'}})
            media.muted=true
            await media.play()
            media.pause()
            const target=media.duration*0.7
            await new Promise(resolve=>{
              media.addEventListener('seeked',resolve,{once:true})
              media.currentTime=target
            })
            return {target,actual:media.currentTime,local:response.url===media.currentSrc,
              range:response.headers.get('content-range'), bytes:(await response.arrayBuffer()).byteLength,
              csp:response.headers.get('content-security-policy'), cache:response.headers.get('cache-control')}
          })
          assert.ok(position.local)
          assert.equal(position.range,'bytes 0-1/'+fixtureVideo.length)
          assert.equal(position.bytes,2)
          assert.match(position.csp,/sandbox/)
          assert.match(position.cache,/private, no-store/)
          assert.ok(position.target>0 && Math.abs(position.target-position.actual)<0.2)
          assert.ok(videoRanges>0)
          const handle=await video.elementHandle()
          const src=await video.evaluate(el=>el.currentSrc)
          const renewed=page.waitForResponse(r=>r.url().endsWith('/rpc/get_class_full_version'))
          await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
          await renewed
          assert.ok(await handle.evaluate((el,{src,time})=>el.isConnected && el.currentSrc===src && Math.abs(el.currentTime-time)<0.2,{src,time:position.actual}))
        }
        await go('guide')
        await button('退出').click()
        await page.locator('.guide-tip-text').waitFor()
        await go('records')
        await count(2)
        await enter()
        await count(4)
        await record(3).getByRole('button',{name:/附件 1/}).click()
        const attachment=record(3).getByRole('button',{name:/续篇附件/})
        await attachment.waitFor()
        const annotationToggle=record(3).getByRole('button',{name:'集注 · 1',exact:true})
        await annotationToggle.click()
        await record(3).getByText('已发表的补记').waitFor()
        assert.ok(await attachment.isVisible())
        await annotationToggle.click()
        await fits()
        const attachmentDownload=page.waitForEvent('download')
        await attachment.click()
        assert.equal(await fs.readFile(await (await attachmentDownload).path(),'utf8'),fixtureImage)
        await tab('续篇').click()
        await count(2)
        await search.fill('续篇测试')
        await count(1)
        assert.equal(new URL(page.url()).search,'')
        assert.equal(await button('阅读数字书页续篇测试').count(),0)
        assert.equal(await page.locator('#continuation-directory').count(),0)
        await page.locator('.record-total').filter({hasText:'1 条记录'}).waitFor()
        assert.equal(await search.inputValue(),'续篇测试')
        await page.getByRole('link',{name:'回看纸本'}).click()
        await located(0)
        assert.equal(await tab('正篇').getAttribute('aria-selected'),'true')
        await goBack()
        await record(1).waitFor()
        assert.equal(await tab('续篇').getAttribute('aria-selected'),'true')
        assert.equal(await search.inputValue(),'续篇测试')
        await search.fill('')
        await tab('全部篇章').click()
        await count(4)
        await page.getByRole('tab',{name:'书面记录',exact:true}).click()
        const scan=page.getByRole('button',{name:/查看手写记录第 .* 页大图/})
        await scan.waitFor()
        assert.equal(await compose.count(),1)
        await compose.click()
        await editor.getByRole('listitem').first().getByText(/纸本夹具/).waitFor()
        await pick.fill(origin+'records?chapter=continuation#record-'+id(3))
        await editor.getByRole('button',{name:/受限续篇夹具/}).click()
        await editor.getByLabel('集注正文').waitFor()
        await page.keyboard.press('Escape')
        await editor.waitFor({state:'detached'})
        await scan.waitFor()
        const protectedPath=await scan.locator('img').getAttribute('src')
        await scan.locator('img').evaluate(image=>image.decode())
        assert.equal(await scan.locator('img').evaluate(image=>image.naturalWidth),40)
        await scan.click()
        await page.waitForFunction(()=>document.querySelector('.image-viewer-image')?.naturalWidth===80)
        assert.notEqual(await page.locator('.image-viewer-image').getAttribute('src'),protectedPath)
        const file=page.waitForEvent('download')
        await page.getByRole('button',{name:'下载原件',exact:true}).click()
        assert.equal(await fs.readFile(await (await file).path(),'utf8'),fixtureImage)
        await page.getByRole('button',{name:'关闭大图'}).click()
        const cross=page.getByRole('navigation',{name:'跨页原件'})
        await cross.getByRole('button',{name:'第 02 页'}).click()
        await button('接续 · 返回正文起页').click()
        await record(0).waitFor()
        await button('下一页').focus()
        await page.keyboard.press('ArrowRight')
        await button('接续 · 返回正文起页').waitFor()
        await button('下一页').click()
        await page.waitForSelector('.written-record-content[data-digital]')
        assert.equal(await page.locator('.written-record-image').count(),0)
        assert.equal(await page.getByText('暂无对应扫描页').count(),0)
        await page.getByRole('combobox',{name:'跳转书面页'}).click()
        await page.getByRole('option').first().waitFor()
        assert.equal(await page.getByRole('option').count(),3)
        assert.equal(await page.getByRole('option',{name:/续篇/}).count(),0)
        await page.keyboard.press('Escape')
        await record(2).waitFor()
        assert.equal(await tab('续篇').count(),0)
        assert.equal(await tab('全部篇章').count(),0)
        assert.equal(await tab('正篇').count(),0)
        assert.ok(await button('下一页').isDisabled())
        assert.equal(await page.locator('.record-total').innerText(),'2 条记录')
        await page.getByRole('link',{name:'跨篇跳转'}).click()
        await located(1)
        await tab('续篇').waitFor()
        await goBack()
        await record(2).waitFor()
        await page.locator('.written-record-content[data-digital]').waitFor()
        await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
        await record(2).waitFor()
        await page.locator('.written-record-content[data-digital]').waitFor()
        await fits()
        await tab('按条记录').click()
        await count(4)
        await page.evaluate(()=>{location.hash='record-2001-01-01-01.json'})
        await located(0)
        const checksBeforeSearch=fullChecks
        if(width < 768) await page.getByRole('button',{name:'切换侧栏',exact:true}).click()
        await page.locator('a[href$="/search"]').last().click()
        // Search controls mount before the full-scope index is ready.
        await page.getByText('已索引 6 个条目',{exact:true}).waitFor()
        assert.equal(fullChecks,checksBeforeSearch,'navigating to search must not restart permission verification')
        await page.getByLabel('搜索档案').fill('受限续篇夹具')
        await page.getByText('受限续篇夹具',{exact:true}).first().waitFor()
        assert.ok(!new URL(page.url()).searchParams.has('q'), 'complete search terms stay out of browser history')
        await page.locator('main a[href*="#record-'+id(3)+'"]').click()
        await located(3)
        await goBack()
        await page.getByText('受限续篇夹具',{exact:true}).first().waitFor()
        assert.equal(await page.getByLabel('搜索档案').inputValue(),'受限续篇夹具')
        assert.ok(!new URL(page.url()).searchParams.has('q'))
        await tab('正篇').click()
        await page.getByText('没有找到匹配条目').waitFor()
        assert.equal(await tab('正篇').getAttribute('aria-selected'), 'true')
        assert.equal(new URL(page.url()).search, '')
        if(width < 768) await page.getByRole('button',{name:'切换侧栏',exact:true}).click()
        await page.locator('a[href$="/quotes"]').last().click()
        await page.getByLabel('排序方式',{exact:true}).waitFor()
        await page.evaluate(() => { location.hash='quote-fixture-hidden' })
        await page.locator('#quote-fixture-hidden').getByText('隐藏名言夹具',{exact:true}).waitFor()
        const verifyPath=r=>r.url().endsWith('/rpc/get_class_full_version')
        pendingVerification=Promise.withResolvers()
        const restoring=page.waitForRequest(verifyPath)
        await page.goto(origin+'records')
        await restoring
        assert.equal(await page.locator('main .record-surface').count(),0,'cold restore must wait for permission')
        pendingVerification.resolve()
        pendingVerification=undefined
        await count(4)
        assert.equal(await page.evaluate(async url => (await fetch(url)).ok,protectedPath),false)
        assert.equal(await page.evaluate(()=>[...Object.values(sessionStorage),...Object.values(localStorage)].some(v=>v.includes('受限续篇夹具'))),false)
        const previous=await record(3).elementHandle()
        await compose.click()
        await editor.getByRole('button',{name:/受限续篇夹具/}).click()
        await editor.getByLabel('集注正文').fill('切换范围前的草稿')
        await editor.getByText('仅在内存中暂存').waitFor()
        assert.equal(await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage]).includes('切换范围前的草稿')),false)
        await page.keyboard.press('Escape')
        await page.getByRole('button',{name:'保留草稿并关闭'}).click()
        await editor.waitFor({state:'detached'})
        await compose.click()
        await editor.getByRole('button',{name:'恢复草稿'}).click()
        assert.equal(await editor.getByLabel('集注正文').inputValue(),'切换范围前的草稿')
        fullVersion='3'
        await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
        await previous.waitForElementState('hidden')
        await editor.waitFor({state:'detached'})
        await count(4)
        await compose.click()
        await editor.getByLabel('搜索原记录').waitFor()
        assert.equal(await editor.getByRole('button',{name:'恢复草稿'}).count(),0)
        await page.keyboard.press('Escape')
        await editor.waitFor({state:'detached'})
        // A frozen tab may resume after the hard deadline before timers execute.
        pendingVerification=Promise.withResolvers()
        const expired=page.waitForRequest(verifyPath)
        await page.clock.setFixedTime(new Date(Date.now()+61_000))
        await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})))
        await expired
        await record(3).waitFor({state:'detached'})
        assert.equal(await page.locator('main .record-surface').count(),0)
        pendingVerification.resolve()
        pendingVerification=undefined
        await count(4)
        const granted=await record(3).elementHandle()
        await page.waitForTimeout(300)
        pendingVerification=Promise.withResolvers()
        const verification=page.waitForRequest(verifyPath)
        const timeout=page.waitForEvent('requestfailed',{predicate:verifyPath,timeout:8000})
        await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
        await verification
        assert.ok(await granted.evaluate(el=>el.isConnected),'slow check keeps a valid grant mounted')
        await timeout
        pendingVerification.resolve()
        pendingVerification=undefined
        await count(2)
        assert.equal(await page.getByText('受限续篇夹具',{exact:true}).count(),0)
        await enter()
        await count(4)
        if(width===1280) {
          const other=await ctx.newPage()
          await other.goto(origin+'guide')
          await other.evaluate(()=>{
            const grant=JSON.parse(localStorage.getItem('classRecord:inviteAccess'))
            localStorage.setItem('classRecord:inviteAccess',JSON.stringify({...grant,token:'test-replacement'}))
          })
          await count(2)
          assert.equal(await page.evaluate(()=>sessionStorage.getItem('classRecord:fullRequested')),null)
          await other.close()
          await enter()
          await count(4)
          adminRole=false
          await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
          await count(2)
          assert.equal(await page.getByText('记录加载失败',{exact:true}).count(),0)
          assert.equal(await page.getByText('受限续篇夹具',{exact:true}).count(),0)
          await page.reload()
          await count(2)
        }
        valid=false
        await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
        await page.waitForFunction(()=>!document.querySelector('main .record-surface'))
      } else {
        await count(2)
        assert.equal(hiddenReads,0)
        assert.equal(await page.getByText('受限续篇夹具').count(),0)
        assert.equal(await tab('书面记录').count(),0)
        assert.equal(await button(/阅读数字书页/).count(),0)
        const snapshot={records:await page.locator('main').innerText()}
        await tab('续篇').click()
        await count(1)
        assert.equal(new URL(page.url()).search,'?chapter=continuation')
        await page.reload()
        await count(1)
        assert.equal(await page.locator('#continuation-directory').count(),0)
        await record(1).waitFor()
        await page.getByRole('link',{name:'回看纸本'}).click()
        await located(0)
        assert.equal(new URL(page.url()).search,'?chapter=main')
        await goBack()
        await record(1).waitFor()
        assert.equal(new URL(page.url()).search,'?chapter=continuation')
        await page.goto(origin+'records/?chapter=main&view=written#record-'+id(1))
        await located(1)
        assert.equal(await tab('书面记录').count(),0)
        await page.reload()
        await located(1)
        await page.goto(origin+'records#record-2001-01-01-01.json')
        await page.getByText(/未找到要跳转的记录/).waitFor()
        assert.equal(new URL(page.url()).hash,'')
        await page.goto(origin+'search?q=正文')
        await page.locator('#search-record').waitFor()
        snapshot.search=await page.locator('main').innerText()
        await page.goto(origin+'person?id=fixture')
        await count(2)
        await page.getByText('续篇测试',{exact:true}).waitFor()
        assert.equal(await compose.count(),1)
        await tab('续篇').click()
        await count(1)
        const personHref=page.url()
        await compose.click()
        await editor.getByRole('listitem').first().getByText(/续篇测试/).waitFor()
        await pick.fill('纸本夹具')
        await editor.getByRole('listitem').getByRole('button').click()
        await editor.getByLabel('集注正文').waitFor()
        await page.keyboard.press('Escape')
        await editor.waitFor({state:'detached'})
        assert.equal(page.url(),personHref)
        assert.equal(await tab('续篇').getAttribute('aria-selected'),'true')
        await tab('全部篇章').click()
        await count(2)
        snapshot.person=await page.locator('main').innerText()
        ordinary.push(snapshot)
        if (extra) {
          for(const anchor of ['quote-fixture-retired','quote-fixture-hidden']) {
            await page.goto(origin+'quotes#'+anchor)
            await page.getByText('该内容不可用或无法定位。',{exact:true}).waitFor()
          }
          testDatePrecision=true
          await page.goto(origin+'timeline')
          await page.getByRole('tab',{name:'毕业以后',exact:true}).click()
          const yearButton=year=>page.getByRole('button',{name:new RegExp('^'+year+' 年')})
          await yearButton('2031').click()
          await page.getByText(/月日待考\s+1 条/).waitFor()
          await page.getByText(/日期待考\s+1 条/).waitFor()
          const activeDays=page.locator('article').filter({hasText:'有记录天数'}).locator('strong')
          assert.equal(await activeDays.innerText(),'1')
          await page.reload()
          await page.locator('a.daily-distribution-cell[data-records="present"]').click()
          await count(1)
          await record(11).waitFor()
          assert.equal(new URL(page.url()).search,'?chapter=continuation&year=2031&month=04&day=12')
          await page.goBack()
          await page.getByRole('link',{name:/月日待考\s+1 条/}).click()
          await count(1)
          await record(10).waitFor()
          await page.goBack()
          await page.getByRole('link',{name:/日期待考\s+1 条/}).click()
          await count(1)
          await record(1).waitFor()
          await page.goBack()
          await page.getByRole('link',{name:'日期待考',exact:true}).click()
          await count(1)
          await record(14).waitFor()
          await page.goBack()
          await yearButton('2032').click()
          await page.getByText('该年记录的月日待考').waitFor()
          await yearButton('2033').click()
          await page.getByText(/日期待考\s+1 条/).waitFor()
          assert.equal(await activeDays.innerText(),'0')
          assert.equal(await yearButton('2099').count(),0)
          await tab('全档案').click()
          await yearButton('2001').waitFor()
          await yearButton('2031').waitFor()
          assert.equal(await page.getByText('全部记录',{exact:true}).locator('..').locator('strong').innerText(),'7')
          await page.goto(origin+'records?chapter=continuation')
          await count(6)
          await fits()
          await select('全部年份','2031 年')
          await count(3)
          await select('全部月份','月日待考')
          await count(1)
          await record(10).waitFor()
          await tab('正篇').click()
          await record(0).waitFor()
          assert.equal(new URL(page.url()).search,'?chapter=main')
          await page.goto(origin+'person?id='+id(30)+'&chapter=continuation&mode=authored')
          await count(6)
          assert.equal(await tab('记录的事件').getAttribute('aria-selected'),'true')
          await tab('参与的事件').click()
          await count(6)
          await page.goto(origin+'search?q=2034-05-01&chapter=continuation')
          await page.locator('#search-record').waitFor()
          await tab('正篇').click()
          await page.getByText('没有找到匹配条目').waitFor()
          await tab('续篇').click()
          await page.locator('main a[href*="#record-'+id(11)+'"]').click()
          await located(11)
          await goBack()
          await page.locator('#search-record').waitFor()
          assert.equal(new URL(page.url()).searchParams.get('chapter'),'continuation')
          await page.goto(origin+'quotes#quote-fixture-new')
          const quote=page.locator('#quote-fixture-new')
          await quote.getByText(/续篇 · 2031-04-12/).waitFor()
          assert.equal(await quote.locator('a a').count(),0)
          assert.match(await quote.locator('blockquote').innerText(),/续篇原话，同伴还记得/)
          await quote.getByRole('link',{name:'同伴',exact:true}).click()
          await page.locator('.person-intro').waitFor()
          assert.equal(new URL(page.url()).searchParams.get('id'),'fixture')
          await page.goBack()
          await quote.waitFor()
          await select('排序方式','按内容')
          await quote.click({position:{x:16,y:16}})
          await located(11)
          assert.equal(await record(11).locator('a a').count(),0)
          const originalQuote=record(11).getByRole('link',{name:'续篇原话，同伴还记得。',exact:true})
          assert.match(await originalQuote.getAttribute('href'),/#quote-fixture-new$/)
          assert.equal(await record(11).getByRole('link',{name:'同伴',exact:true}).count(),0)
          assert.equal(await record(11).locator('.record-body .person-link').innerText(),'测试人物')
          await goBack()
          await quote.waitFor()
          assert.equal(await page.getByLabel('排序方式',{exact:true}).innerText(),'按内容')
          await quote.locator('[data-quote-source]').click()
          await located(11)
          await record(11).locator('.record-body .person-link').click()
          await page.locator('.person-intro').waitFor()
          assert.equal(new URL(page.url()).searchParams.get('id'),'fixture')
          await page.goBack()
          await record(11).waitFor()
          noContinuation=true
          await page.goto(origin+'records?chapter=continuation')
          await page.getByText('续篇尚未落笔').waitFor()
          await tab('全部篇章').click()
          await count(1)
          assert.equal(await page.locator('#continuation-directory,.record-section-heading').count(),0)
          await page.goto(origin+'timeline?chapter=continuation')
          await page.getByText('续篇尚未落笔').waitFor()
          expanded=true
          await page.goto(origin+'records?chapter=continuation&year=2201')
          await count(2)
          assert.ok(offsets.includes(0)&&offsets.includes(500),'continue loading beyond one results page')
          await record(1506).waitFor()
          const filteredHref=page.url()
          await compose.click()
          const choices=editor.getByRole('listitem')
          await choices.first().getByText('本机分页样例 506',{exact:true}).waitFor()
          assert.equal(await choices.count(),16)
          await button('显示更多记录').click()
          assert.equal(await choices.count(),32)
          await pick.fill('本机分页样例 301')
          await choices.getByRole('button').click()
          await editor.getByLabel('集注正文').waitFor()
          await page.keyboard.press('Escape')
          await editor.waitFor({state:'detached'})
          assert.equal(page.url(),filteredHref)
          await count(2)
          assert.equal(await page.locator('#continuation-directory').count(),0)
          await page.goto(origin+'records')
          await count(507)
          await fits()
          await page.goto(origin+'records#record-'+id(1000))
          await located(1000)
          await count(507)
          await page.goto(origin+'search?q=本机分页样例%20506&chapter=continuation')
          const lastResult = page.locator('main a[href*="#record-'+id(1506)+'"]')
          await lastResult.waitFor()
          const query = page.getByLabel('搜索档案')
          await query.fill('本机分页样例')
          await page.waitForFunction(()=>document.querySelectorAll('#search-record + ul a').length===507)
          await tab('正篇').click()
          await page.getByText('没有找到匹配条目').waitFor()
          // Type before the chapter change commits its full list of results.
          await tab('全部篇章').click()
          await query.fill('本机分页样例 506')
          await lastResult.waitFor()
          await page.waitForFunction(()=>document.querySelectorAll('#search-record + ul a').length===1)
          assert.equal(await query.inputValue(),'本机分页样例 506')
          assert.equal(new URL(page.url()).searchParams.get('q'),'本机分页样例 506')
          assert.equal(new URL(page.url()).searchParams.has('chapter'), false)
          await fits()
          assert.equal(hiddenReads,0)
        }
      }
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
      counts.push({admin,width,extra,video_ranges:videoRanges,passed:true})
    } finally {await ctx.close()}
  }
  assert.deepEqual(ordinary[0],ordinary[1],'ordinary observable output is independent of hidden entities')
  console.log(JSON.stringify(counts))
} finally {await browser.close();await new Promise(resolve=>site.httpServer.close(resolve))}
