// Local fixtures only. The preview never imports the private archive or connects to a database.
import { readFileSync } from 'node:fs'

const uuid = number => '00000000-0000-4000-8000-' + String(number).padStart(12, '0')
const person = (id, name) => '[[person:' + id + '|' + name + ']]'
const names = [
  ['lin', '林舟', '阿舟', '总坐在窗边，负责保管班里的相机。'],
  ['he', '青禾', '禾苗', '常在黑板报的角落里画一棵树。'],
  ['xu', '许言', '小许', '图书角管理员。最喜欢借阅卡上密密麻麻的名字。'],
  ['qiao', '乔一', '小乔', '运动会接力队的第一棒。'],
  ['zhou', '周老师', '', '每周五留十分钟给大家读诗。', '语文'],
  ['yu', '余老师', '', '习惯在黑板右边留一道思考题。', '数学'],
  ['visitor', '校刊编辑部', '', '校园广播与图文征集。'],
]
export const people = names.map(([id, name, alias, bio, subject], index) => ({
  id, name, archive_id: uuid(index + 100), aliases: id === 'he' ? [alias, '小画家'] : alias ? [alias] : [], alias, bio, subject,
  role: subject ? 'teacher' : id === 'visitor' ? 'other' : 'student',
  main: id === 'zhou', avatar_url: index < 3 ? 'images/avatars/' + id + '.svg' : '',
}))

export function sampleArchive(withFilm, now = new Date()) {
  const today = '2024-' + [now.getMonth() + 1, now.getDate()].map(i => String(i).padStart(2, '0')).join('-')
  const entries = [
    ['2022-09-01', '第一张座位表', person('he', '青禾') + '在靠窗的那一列找到了自己的名字。大家轮流上台，给这间教室留下第一句话。', {importance: 'important'}],
    ['2022-10-14', '跑道上的白线', '最后一棒冲过终点，' + person('qiao', '乔一') + '还举着接力棒跑了半圈。[[material:games|运动会赛程]]', {annotation: '样例记录横跨两张纸页。可从书面页查看两张模拟原件。'}],
    ['2023-03-17', '图书角开张', person('xu', '许言') + '带来了十几本旧书，' + person('he', '青禾') + '帮忙登记。第一张借阅卡写着「[[quote:page-one|翻到哪一页，都可以重新开始。]]」'],
    ['2023-03-20', '三月的课间', '风把值日表吹到了走廊，' + person('lin', '林舟') + '和' + person('xu', '许言') + '用两枚磁铁把它重新贴好。', {record_time: '10:15'}],
    ['2023-03-20', '午后', '窗台上的豆苗又长高了一截。', {record_time: '14:10', record_kind: 'date_entry'}],
    ['2023-09-08', '一场阵雨', '放学铃响了，大家挤在走廊等雨停。' + person('zhou', '周老师') + '念了一首写雨的诗。'],
    [today, '写在黑板一角', person('he', '青禾') + '把今天的云画在了值日生的名字旁边。下课前，画里多了两只飞过操场的小鸟。'],
    ['2024-05-12', '没有发出的信', '这是仅供本机演示管理员范围的正篇合成条目。', {hidden: true}],
    ['2025-06-06', '散场之前', '收拾教室用了整整一节课。' + person('lin', '林舟') + '把最后几张照片夹进书里。[[quote:last-bell|以后见面，还是按座位坐吧。]]', {importance: 'important'}],
    ['2023-03', '补记 · 一盒粉笔', '记得那盒粉笔有六种颜色。确切的日子已记不清了。', {source_kind: 'digital', written_date: '2025-07-01'}],
    ['2025-08-23', '回到老校门', '毕业后的第一次碰面。' + person('qiao', '乔一') + '来得最早，站在老校门边等我们。\n\n翻看[[record:' + uuid(2) + '|当年的运动会]]，才发现大家又穿了同一件白色短袖。 [[illu:gate.svg]]', {importance: 'important', attachments: [{file:'data/attachments/day.txt', name:'当日行程.txt'}]}],
    ['2025-12', '从北方寄来的明信片', '信封上只有一个模糊的十二月邮戳。' + person('xu', '许言') + '认出了那座小小的钟楼。'],
    ['2026', '重读旧日记', '把旧日记读到最后一页，才发现封底还有一张书签。'],
    ['2026-04-18', '隔着屏幕的合照', '视频接通以后，' + person('qiao', '乔一') + '先打开了镜头。大家自觉坐成了当年的座位表。' + person('he', '青禾') + '说「[[quote:window|靠窗的位置还空着。]]」' + (withFilm ? '\n\n[[video:reunion.mp4]]' : ''), {record_time: '19:40', written_date: '2026-04-20', source_note: '本机合成示例，人物与事件均属虚构。'}],
    ['2026-04-18', '晚一点的来信', person('lin', '林舟') + '给' + person('qiao', '乔一') + '补上了迟到的问候。\n\n' + ['车站的钟还慢了五分钟。', '沿着熟悉的小路向前，只有街角的旧书店还亮着灯。', '书架上有一本旧地图，翻开以后可以看见那条早已改道的小河。', '隔着玻璃，店主指了指墙上的一张旧照片。', '照片边缘的自行车，只露出半个车轮。', '我们把这张照片放在最后一页。'].join('\n\n'), {record_time: '21:30'}],
    [null, '没有落款的照片', '在旧书里找到的照片，拍摄日期待考。[[anno:背面有一行铅笔字。|查看背面]]'],
    ['2028-02', '留在相册里', '这是仅供本机演示权限复核的续篇合成条目。', {hidden: true}],
  ]
  const records = entries.map(([date, title, content, extra], index) => ({
    archive_id: uuid(index + 1), chapter: index < 10 ? 'main' : 'continuation',
    source_kind: index < 9 ? 'paper' : 'digital', record_kind: 'entry',
    record_date: date, visible_order: index + 1, title, content, hidden: false,
    author: people[index % 4].id, importance: 'normal', attachments: [], ...extra,
  }))
  const members = [[31, 1, 2], [2, 32, 3, 4, 5], [6, 7, 8, 9]].flatMap((ids, page) =>
    ids.map((id, index) => ({
      page: '0' + (page + 1), entity_id: uuid(id), position: index + 1,
      role: id !== 2 ? 'whole' : page ? 'end' : 'start',
    })))
  const tables = {
    class_archive_records: records,
    class_people: people,
    class_page_messages: [{page:'01', archive_id:uuid(31), author:'he', hidden:false, content:'把每一次普通的相遇写下来。'}],
    class_archive_supplements: [{page:'02', archive_id:uuid(32), author:'xu', hidden:false, visible_order:1, content:'本页由图书角的同学补记。'}],
    class_record_pages: ['01','02','03'].map(page => ({page, image_path:'images/record-pages/' + page + '.svg', hidden:false})),
    class_materials: [
      {material_id:'games', archive_id:uuid(41), title:'秋季运动会赛程', content:'接力赛安排在下午。请在检录前十分钟到跑道边集合。\n\n[[table:3x2|时刻|项目|09:00|跳远|15:30|接力跑]]\n\n[[record:' + uuid(2) + '|回到运动会当天]]'},
      {material_id:'books', archive_id:uuid(42), title:'图书角借阅约定', content:'一次借一本。还书前，请把借阅卡放回书的最后一页。\n\n[[record:' + uuid(3) + '|图书角开张]]'},
    ],
    class_quiz_questions: [{id:'local', question_type:'fill', prompt:'样例图书角一次可以借几本书？', answer:'一本', explanation:'参见图书角借阅约定。', raw:{}}],
    class_credits_page: {
      id:'main', title:'编日史制作组',
      sections:[
        {title:'记录与整理',members:['记录　'+person('lin','林舟')+'、'+person('he','青禾'), '资料校阅　'+person('xu','许言')+'、'+person('qiao','乔一')]},
        {title:'图文设计',members:['插图　'+person('he','青禾'), '版面　'+person('visitor','校刊编辑部')]},
      ],
      thanks:['感谢每一个愿意为共同记忆留下文字的人。','也谢谢'+person('zhou','周老师')+'和'+person('yu','余老师')+'，陪我们重读这一段时光。'],
      original_images:[{title:'关于示例',content:'此处的姓名、事件和原件均为本地合成，仅用于体验功能。\n[[illu:gate.svg]]'}],
    },
    class_private_assets: {width: 1600, height: 900},
  }
  return { tables, members }
}

export function sampleTables({ tables, members }, key, url, body, role) {
  const admin = role === 'DEMO-ADMIN'
  const available = admin || role === 'DEMO' || role === 'DEMO-MAIN'
  const records = tables.class_archive_records.filter(r =>
    (admin || !r.hidden) && (role !== 'DEMO-MAIN' || r.chapter === 'main'))
  if (key === 'verify_invite_code') {
    const code = String(body.input_code || '').toUpperCase()
    return ['DEMO', 'DEMO-ADMIN', 'DEMO-MAIN'].includes(code)
      ? { ok: true, accessToken: code } : { ok: false }
  }
  if (key === 'refresh_invite_access') return available && role === body.input_token
  if (!available) return null
  switch (key) {
    case 'get_class_annotations': {
      const visible = [...records,...tables.class_page_messages,...tables.class_archive_supplements]
        .filter(r=>!r.hidden || (admin && body.include_hidden))
      if (!body.wanted) return Object.fromEntries(visible.map(r=>[r.archive_id,0]))
      return visible.some(r=>r.archive_id===body.wanted) ? [] : null
    }
    case 'get_class_data_version': return role === 'DEMO-MAIN' ? '12' : '11'
    case 'has_class_record_admin_access': return admin
    case 'get_class_full_version': return admin ? '13' : null
    case 'get_class_paper_members':
      return members.filter(m => m.entity_id !== uuid(8) || (admin && body.include_hidden))
    case 'get_class_archive_complete_order':
      return admin ? records.map(r => ({ entity_id: r.archive_id, archive_id: r.archive_id, editorial_order: r.visible_order })) : []
    case 'get_class_scan_preview': return admin ? body.wanted : null
    case 'get_class_media_location': return body.wanted
    case 'get_class_credit_attachments': return admin ? [{ object_name: 'hidden/data/attachments/credits.svg' }] : []
    case 'resolve_class_archive_file':
      return admin && body.include_hidden && body.wanted === '2022-10-14-01.json' ? uuid(2) : null
    case 'class_record_pages':
    case 'class_quiz_questions': return admin ? tables[key] : []
    case 'class_page_messages':
    case 'class_archive_supplements':
    case 'class_archive_records': {
      const rows = key === 'class_archive_records' ? records : tables[key]
      return rows.filter(r => r.hidden === (url.searchParams.get('hidden') === 'eq.true'))
    }
    default: return Object.hasOwn(tables, key) ? tables[key] : null
  }
}

function fixtureImage(width, height, title, lines = []) {
  const step = Math.floor(width / 18)
  const drawing = lines.map((text, i) => '<text x="' + step + '" y="' + (step * (5+i*2)) + '">' + text + '</text>').join('')
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height + '">'
    + '<rect width="100%" height="100%" fill="#f5ecd9"/><g fill="#304d48" font-family="serif" font-size="' + step * 0.65 + '">'
    + '<text x="' + step + '" y="' + step * 2 + '" font-size="' + step + '">' + title + '</text>'
    + '<path d="M' + step + ' ' + step * 3 + 'h' + step * 16 + '" stroke="#935433" stroke-width="3"/>'
    + drawing + '</g></svg>'
  return Buffer.from(svg)
}

export function sampleMedia(film) {
  const media = new Map()
  media.set('data/attachments/day.txt', ['text/plain; charset=utf-8', Buffer.from('本机示例行程\n下午三时　校门口集合\n')])
  if (film) media.set('data/attachments/reunion.mp4', ['video/mp4', film])
  for (const page of ['01','02','03']) {
    media.set('images/record-pages/' + page + '.svg', ['image/svg+xml', fixtureImage(800, 1080,
      '模拟原件　／　' + page, ['班级日志　·　本机示例', '这是一张合成的纸页。', '打开大图可以缩放、拖动或下载。'])])
  }
  for (const p of people.filter(p => p.avatar_url))
    media.set(p.avatar_url, ['image/svg+xml', fixtureImage(200, 200, p.name, ['合成人物'])])
  media.set('images/private/meal-map.png', ['image/svg+xml', readFileSync(new URL('./neighborhood.svg', import.meta.url))])
  media.set('data/attachments/qb.jpg', ['image/svg+xml', readFileSync(new URL('./flight.svg', import.meta.url))])
  for (const [key, title] of [
    ['data/attachments/gate.svg', '老校门　／　示例图'],
    ['hidden/data/attachments/credits.svg', '致谢　／　管理员示例图'],
  ]) media.set(key, ['image/svg+xml', fixtureImage(960, 600, title, ['此图为本机测试素材。'])])
  const dimensions = { 'data/attachments/gate.svg':[960,600], 'data/attachments/reunion.mp4':[640,360] }
  for (const prefix of ['', 'hidden/'])
    media.set(prefix + 'data/attachments/record-media-dimensions.txt',
      ['application/json', Buffer.from(JSON.stringify({version:1, dimensions}))])
  return media
}
