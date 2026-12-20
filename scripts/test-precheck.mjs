// 대회 전 점검(src/lib/precheck.ts, precheck-load.ts) 검증 — 읽기 전용
//   실행: phase2-frontend 폴더에서  node scripts/test-precheck.mjs [대회 id ...]
//   ① 실제 대회 자료를 읽어 점검 결과를 출력 (id 를 안 주면 최근 대회 전부)
//   ② 실제 자료를 메모리에서만 일부러 망가뜨려, 각 문제가 잡히는지 확인 (DB 는 건드리지 않음)
import ts from 'typescript'
import { createClient } from '@supabase/supabase-js'
import { readFileSync, writeFileSync, mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { pathToFileURL } from 'url'

let c = readFileSync(new URL('../.env.local', import.meta.url), 'utf8'); if (c.charCodeAt(0) === 0xFEFF) c = c.slice(1)
c.split(/\r?\n/).forEach(l => { l = l.trim(); if (!l || l[0] === '#') return; const i = l.indexOf('='); if (i < 1) return; process.env[l.slice(0, i).trim()] = l.slice(i + 1).trim().replace(/^["']|["']$/g, '') })
const dir = mkdtempSync(join(tmpdir(), 'precheck-'))
for (const f of ['precheck', 'precheck-load']) {
  const src = readFileSync(new URL(`../src/lib/${f}.ts`, import.meta.url), 'utf8')
  writeFileSync(join(dir, f + '.mjs'), ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } }).outputText)
}
const { runPrecheck, summarize } = await import(pathToFileURL(join(dir, 'precheck.mjs')).href)
const { loadPrecheckInput } = await import(pathToFileURL(join(dir, 'precheck-load.mjs')).href)

const svc = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } })
const appA = process.env.APP_A_SUPABASE_URL
  ? createClient(process.env.APP_A_SUPABASE_URL, process.env.APP_A_SERVICE_ROLE_KEY || process.env.APP_A_ANON_KEY, { auth: { persistSession: false } }) : null

let ids = process.argv.slice(2)
const quiet = ids.includes('--quiet'); ids = ids.filter(x => x !== '--quiet')
if (!ids.length) ids = (await svc.from('events').select('id').order('date', { ascending: false }).limit(12)).data.map(e => e.id)
const MARK = { fail: '[!!]', warn: '[ ?]', ok: '[OK]', info: '[i ]' }
const inputs = []
for (const id of ids) {
  const t0 = Date.now(); const input = await loadPrecheckInput(svc, appA, id); const ms = Date.now() - t0
  const items = runPrecheck(input); const s = summarize(items); inputs.push(input)
  console.log(`\n=== ${input.event.name} (${input.event.date}, ${input.event.event_type}) — 고칠 것 ${s.fail} · 확인 ${s.warn} · 통과 ${s.ok} · ${ms}ms`)
  for (const it of items) {
    if (quiet && (it.level === 'ok' || it.level === 'info')) continue
    console.log(`${MARK[it.level]} ${it.group} | ${it.title}${it.detail ? ' — ' + it.detail : ''}`)
    if (it.list && it.level !== 'ok') console.log('       ' + it.list.slice(0, 6).join('\n       ') + (it.list.length > 6 ? `\n       … 외 ${it.list.length - 6}` : ''))
  }
  // PIN 값이 결과에 새지 않는지
  const pins = [...input.teams, ...input.clubs].map(x => x.pin).filter(Boolean)
  const text = JSON.stringify(items)
  if (pins.some(p => text.includes(`"${p}"`) || new RegExp(`(^|[^0-9])${p}([^0-9]|$)`).test(text.replace(/\d{4}-\d{2}-\d{2}/g, ''))))
    console.log('[!!] 결과 문구에 PIN 으로 보이는 숫자가 들어 있음 — 확인 필요')
}

// ── ② 일부러 망가뜨려서 잡히는지 ──
let pass = 0, fail = 0
const clone = x => JSON.parse(JSON.stringify(x))
const expect = (label, input, level, re) => {
  const hit = runPrecheck(input).find(i => i.level === level && re.test(i.title))
  hit ? pass++ : fail++
  console.log(`${hit ? 'PASS' : 'FAIL'}  ${label}${hit ? '' : '  → ' + level + ' ' + re}`)
}
const indiv = inputs.find(i => i.event.event_type !== 'team' && i.groups.length > 3 && i.matches.some(m => m.court))
const team = inputs.find(i => i.event.event_type === 'team' && i.ties.length > 10)
console.log('\n=== 일부러 만든 문제 ===')
if (indiv) {
  const open = x => { x.matches.forEach(m => { m.status = 'PENDING' }); x.event.status = 'active'; return x }  // 대회 전 상태처럼
  let x
  x = clone(indiv); x.teams[1].pin = x.teams[0].pin = '111111'; expect('서로 다른 팀 같은 PIN', x, 'warn', /같은 PIN을 씁니다/)
  x = clone(indiv); x.teams[0].pin = null; expect('PIN 없는 팀', x, 'fail', /PIN이 없는 팀/)
  x = clone(indiv); x.teams[1].player1_name = x.teams[0].player1_name; x.teams[1].p1_club = x.teams[0].p1_club; x.teams[1].division_id = x.teams[0].division_id
  expect('한 선수가 같은 부서 두 팀', x, 'fail', /같은 부서 두 팀/)
  x = clone(indiv); x.matches.find(m => m.stage === 'GROUP').group_id = null; expect('조 없는 옛 예선 경기', x, 'fail', /조가 없는 옛 예선 경기 1개/)
  x = clone(indiv); x.groupMembers.pop(); expect('조에 안 들어간 팀 + 조·경기 불일치', x, 'fail', /조에 안 들어갔거나/); expect('  └ 조 구성 불일치', x, 'fail', /안 맞는 조/)
  x = clone(indiv); x.matches.splice(x.matches.findIndex(m => m.stage === 'GROUP'), 1); expect('예선 경기 하나 빠짐', x, 'fail', /안 맞는 조 1개/)
  x = clone(indiv); x.matches.splice(x.matches.findIndex(m => m.stage === 'FINALS' && m.round === '결승'), 1); expect('결승 경기 없음', x, 'fail', /라운드 크기/)
  x = open(clone(indiv)); x.matches.find(m => m.court).court = '없는코트-9'; expect('경기장에 없는 코트 이름', x, 'fail', /경기장에 없는 코트 이름/)
  x = open(clone(indiv)); { const a = x.matches.filter(m => m.court && m.court_order != null); a[1].court = a[0].court; a[1].court_order = a[0].court_order; a[1].division_id = a[0].division_id }
  expect('같은 코트 같은 순서 겹침', x, 'fail', /같은 순서에 겹친 경기/)
  x = open(clone(indiv)); x.matches.filter(m => m.stage === 'GROUP').slice(0, 5).forEach(m => { m.court = null }); expect('코트 없는 경기', x, 'warn', /코트가 없는 경기 \d+개/)
  x = clone(indiv); x.divisions[0].match_date = '2020-01-01'; expect('부서 경기일이 대회보다 앞', x, 'fail', /경기일이 대회 시작일보다 앞선/)
  x = open(clone(indiv)); x.event.status = 'completed'; expect("상태 '종료'인데 남은 경기", x, 'fail', /종료.*안 끝난 경기/)
  x = clone(indiv); x.hasMasterPin = false; x.venues[0].hasPin = false; expect('마스터 PIN 없음', x, 'warn', /마스터 PIN이 없습니다/); expect('경기장 PIN 없음', x, 'warn', /경기장 PIN이 없는/)
  x = clone(indiv); x.appA = { entries: [...(indiv.appA?.entries || []), { division: x.divisions[0].name, names: ['가나다', '라마바'] }] }; expect('앱A에만 있는 신청', x, 'warn', /여기에 없는 팀/)
  x = clone(indiv); x.pushIds = []; expect('알림 켠 팀 0', x, 'warn', /알림을 켠 팀 0/)
  // 본선 자리 이름표 — 대회 전 모양으로 되돌려서
  x = open(clone(indiv)); { const dv = x.divisions.find(d => x.matches.some(m => m.division_id === d.id && m.stage === 'FINALS')); const gs = x.groups.filter(g => g.division_id === dv.id)
    const F = x.matches.filter(m => m.division_id === dv.id && m.stage === 'FINALS'); const R = ['128강', '64강', '32강', '16강', '8강', '4강', '결승'].find(r => F.some(m => m.round === r))
    const first = F.filter(m => m.round === R).sort((a, b) => a.slot - b.slot); F.forEach(m => { m.team_a_id = m.team_b_id = m.qualifier_label_a = m.qualifier_label_b = null })
    const labs = gs.flatMap(g => [`${g.group_num}조 1위`, `${g.group_num}조 2위`]).slice(0, first.length * 2)
    first.forEach((m, i) => { m.qualifier_label_a = labs[i * 2] || null; m.qualifier_label_b = labs[i * 2 + 1] || null })
    expect('같은 조 1·2위가 첫 경기에서 만남', x, 'warn', /1·2위가 결승 전에/)
    const y = clone(x); y.matches.find(m => m.id === first[0].id).qualifier_label_b = labs[2]; expect('자리 이름표 중복·빠짐', y, 'fail', /자리가 빠졌거나 겹칩니다/) }
}
if (team) {
  const open = x => { x.ties.forEach(t => { if (!t.is_bye) t.status = 'pending' }); x.event.status = 'active'; return x }
  let x
  x = clone(team); x.clubs[0].pin = x.clubs[1].pin = '222222'; x.clubs[0].captain_name = '가'; x.clubs[1].captain_name = '나'; expect('주장이 다른 클럽 같은 PIN', x, 'fail', /주장이 다른 클럽이 같은 PIN/)
  x = clone(team); x.clubs[0].pin = null; expect('주장 PIN 없는 클럽', x, 'fail', /주장 PIN이 없는 클럽/)
  x = clone(team); { const g = x.ties.find(t => t.round === 'group'); g.group_id = null }; expect('조 없는 옛 예선 대전', x, 'fail', /조가 없는 옛 예선 대전/)
  x = clone(team); x.standings.pop(); expect('순위표와 대전 불일치', x, 'fail', /순위표와 예선 대전이 안 맞는/)
  x = clone(team); { const id = Object.keys(x.rubberCounts)[0]; x.rubberCounts[id] += 1 }; expect('복식 칸 수 불일치', x, 'fail', /복식 칸 수가 안 맞는/)
  x = open(clone(team)); { const a = x.ties.filter(t => t.court_number != null && t.court_order != null && !t.is_bye); a[1].court_number = a[0].court_number; a[1].court_order = a[0].court_order; a[1].division_id = a[0].division_id }
  expect('같은 코트 같은 순서 겹친 대전', x, 'fail', /같은 순서에 겹친 대전/)
  x = open(clone(team)); x.ties.find(t => t.court_number != null && !t.is_bye).court_number = 99; expect('코트 수를 벗어난 번호', x, 'fail', /벗어난 코트 번호/)
  x = clone(team); x.clubMembers = x.clubMembers.filter((m, i) => m.club_id !== x.clubs[0].id || i % 9 === 0); expect('인원 모자란 클럽', x, x.divisions.find(d => d.id === x.clubs[0].division_id)?.allow_empty_order ? 'warn' : 'fail', /인원이 모자/)
  x = clone(team); { const m = x.clubMembers.find(m => m.club_id === x.clubs[0].id); const o = x.clubs.find(c => c.id !== x.clubs[0].id && c.division_id === x.clubs[0].division_id); x.clubMembers.push({ ...m, club_id: o.id }) }
  expect('한 선수가 같은 부서 두 클럽', x, 'fail', /같은 부서 두 클럽/)
}
console.log(`\n일부러 만든 문제: ${pass}개 잡음 · ${fail}개 놓침`)
process.exit(fail ? 1 : 0)
