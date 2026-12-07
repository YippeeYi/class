import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import {preview} from 'vite'
import {chromium} from 'playwright'
import {findSystemChromium} from './layout/browser-runtime.mjs'
const root=path.resolve('frontend')
const site=await preview({root,configFile:path.join(root,'vite.config.ts'),logLevel:'error',preview:{host:'127.0.0.1',port:0}})
const origin=site.resolvedUrls.local[0]
const browser=await chromium.launch({headless:true,executablePath:await findSystemChromium()})
const fixtureVideo = process.env.CLASS_ARCHIVE_VIDEO_FIXTURE
  ? await fs.readFile(process.env.CLASS_ARCHIVE_VIDEO_FIXTURE)
  : null
const seq=['qi','baishi','huaxia'].join('')
const id=i=>'a3b6bbb8-6318-41ad-98f1-'+String(i).padStart(12,'0')
const records=[0,1,2,3].map(i=>({archive_id:id(i),file_name:i===0?'2001-01-01-01.json':id(i)+'.json',record_id:i===0?'R001':id(i),
  record_index:i,within_day_order:i,chapter:i%2?'continuation':'main',source_kind:i===0?'paper':'digital',record_kind:'entry',
  record_date:i===0?'2001-01-01':i===1?'2031-04':i===3?'2099-07':null,author:'fixture',
  content:'正文 [[person:fixture|测试人物]]'+(i===3 && fixtureVideo?' [[video:hidden/fixture.mp4]]':''),
  title:['纸本夹具','续篇测试','受限正篇夹具','受限续篇夹具'][i],hidden:i>=2,attachments:[]}))
const data={class_people:[{id:'fixture',name:'测试人物',aliases:[],role:'student'}],class_materials:[],class_credits_page:null,
  class_record_pages:[{page:'01',hidden:false,image_path:'images/record-pages/fixture.jpeg',start_file:null,end_file:null}],class_page_messages:[],class_page_supplements:[]}
const counts=[]
const fixtureImage='<svg xmlns="http://www.w3.org/2000/svg" width="80" height="120"><rect width="80" height="120" fill="#588"/></svg>'
const ordinary=[]
try {
  for(const [admin,width,extra] of [[false,390,false],[false,390,true],[true,1280,true],[true,390,true]]) {
    let valid=true
    let adminRole=admin
    let hiddenReads=0
    let checks=0
    let videoRanges=0
    const ctx=await browser.newContext({viewport:{width,height:850},reducedMotion:'reduce'})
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
        if(key==='get_class_data_version') return send('1')
        if(key==='get_class_full_version') return send(valid&&adminRole?'2':null)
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
                'accept-ranges':'bytes', 'content-length':String(bytes.length),
                ...(range ? {'content-range':`bytes ${start}-${end}/${fixtureVideo.length}`} : {}),
              },
              body: bytes,
            })
          }
          return route.fulfill({headers:{...headers,'content-type':'image/svg+xml','cache-control':'private, no-store'},body:fixtureImage})
        }
        if(key==='get_class_paper_members') return send([{entity_id:id(0),page:'01',role:'whole',position:1}])
        if(key==='class_records') {
          const hidden=url.searchParams.get('hidden')==='eq.true'
          if(hidden) hiddenReads++
          return send(records.filter(r=>valid && r.hidden===hidden && (!hidden||(adminRole&&extra))))
        }
        return send(data[key] || [])
      })
      await ctx.route('https://api.github.com/**',r=>r.fulfill({json:{stargazers_count:0}}))
      const page=await ctx.newPage()
      page.setDefaultTimeout(10000)
      await page.goto(origin+'records')
      await page.evaluate(() => {
        window.fixtureKeys = []
        window.addEventListener('keydown', event => window.fixtureKeys.push([event.key, event.target.tagName]), true)
      })
      const count=n=>page.waitForFunction(n=>document.querySelectorAll('main .record-surface').length===n,n).catch(async error=>{
        throw new Error(JSON.stringify({admin,width,checks,hiddenReads, state:await page.evaluate(() => ({
          keys:window.fixtureKeys, route:location.href, count:document.querySelectorAll('main .record-surface').length,
          full:document.body.innerText.includes('隐藏记录模式'), focused:document.activeElement?.tagName, input:document.querySelector('[aria-label="搜索记录正文"]')?.value,
        }))}), {cause:error})
      })
      await count(2)
      const search = page.getByLabel('搜索记录正文')
      await search.focus()
      await page.keyboard.type(seq)
      await search.fill('')
      await count(2)
      await search.blur()
      await page.keyboard.type('qibax'+seq.toUpperCase())
      if(admin) {
        await count(4)
        if (fixtureVideo && width===1280) {
          const video=page.locator('main video')
          await video.scrollIntoViewIfNeeded()
          await page.waitForFunction(() => document.querySelector('main video')?.readyState>=2)
          const position=await video.evaluate(async media=>{
            media.muted=true
            await media.play()
            media.pause()
            const target=media.duration*0.7
            await new Promise(resolve=>{
              media.addEventListener('seeked',resolve,{once:true})
              media.currentTime=target
            })
            return {target,actual:media.currentTime}
          })
          assert.ok(position.target>0 && Math.abs(position.target-position.actual)<0.2)
          assert.ok(videoRanges>0)
        }
        await page.keyboard.type(seq)
        await count(2)
        await page.keyboard.type(seq)
        await count(4)
        await page.getByRole('tab',{name:'书面记录',exact:true}).click()
        const scan=page.getByRole('button',{name:/查看手写记录第 .* 页大图/})
        await scan.waitFor()
        const protectedPath=await scan.locator('img').getAttribute('src')
        await scan.click()
        const file=page.waitForEvent('download')
        await page.getByRole('button',{name:'下载原件',exact:true}).click()
        assert.equal(await fs.readFile(await (await file).path(),'utf8'),fixtureImage)
        await page.getByRole('button',{name:'关闭大图'}).click()
        await page.getByRole('button',{name:'下一页'}).click()
        await page.waitForSelector('.written-record-content[data-digital]')
        assert.equal(await page.locator('.written-record-image').count(),0)
        assert.equal(await page.getByText('暂无对应扫描页').count(),0)
        await page.getByRole('combobox',{name:'跳转书面页'}).click()
        await page.getByRole('option',{name:'2031-04 · 续篇测试',exact:true}).click()
        await page.getByRole('heading',{name:'续篇测试',exact:true}).waitFor()
        if(width < 768) await page.getByRole('button',{name:'Toggle Sidebar'}).click()
        await page.locator('a[href$="/search"]').last().click()
        await page.getByLabel('搜索档案').fill('受限续篇夹具')
        await page.getByText('受限续篇夹具',{exact:true}).first().waitFor()
        await page.getByRole('button',{name:'正篇',exact:true}).click()
        await page.getByText('没有找到匹配条目').waitFor()
        await page.goto(origin+'records')
        await count(2)
        assert.equal(await page.evaluate(async url => (await fetch(url)).ok,protectedPath),false)
        assert.equal(await page.evaluate(()=>[...Object.values(sessionStorage),...Object.values(localStorage)].some(v=>v.includes('受限续篇夹具'))),false)
        await page.keyboard.type(seq)
        await count(4)
        adminRole=false
        await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
        await count(2)
        adminRole=true
        await page.keyboard.type(seq)
        await count(4)
        valid=false
        await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
        await page.waitForFunction(()=>!document.querySelector('main .record-surface'))
      } else {
        await count(2)
        assert.equal(hiddenReads,0)
        assert.equal(await page.getByText('受限续篇夹具').count(),0)
        const snapshot={records:await page.locator('main').innerText()}
        await page.goto(origin+'search?q=正文')
        await page.locator('#search-record').waitFor()
        snapshot.search=await page.locator('main').innerText()
        await page.goto(origin+'person?id=fixture')
        await count(2)
        await page.getByText('续篇测试',{exact:true}).waitFor()
        snapshot.person=await page.locator('main').innerText()
        ordinary.push(snapshot)
      }
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
      counts.push({admin,width,extra,video_ranges:videoRanges,passed:true})
    } finally {await ctx.close()}
  }
  assert.deepEqual(ordinary[0],ordinary[1],'ordinary observable output is independent of hidden entities')
  console.log(JSON.stringify(counts))
} finally {await browser.close();await new Promise(resolve=>site.httpServer.close(resolve))}
