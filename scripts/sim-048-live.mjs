// 048 실서버 확인: 비공개 임시 대회를 만들어 기권·조 이동을 실제 트리거와 함께 돌려 보고 지운다.
//   node scripts/sim-048-live.mjs          → 검사 후 삭제
//   node scripts/sim-048-live.mjs cleanup  → 남은 임시 대회 삭제
import { createRequire } from 'module'
import { readFileSync } from 'fs'
import { svc, must } from './sim-hyeophoe/common.mjs'
const PREFIX = '__TEST_SIM_048_', DATE = '2026-01-11'
let pass = 0, fail = 0
const ok = (c, msg, detail) => { console.log(`   ${c ? '✅' : '❌'} ${msg}${!c && detail !== undefined ? '  → ' + JSON.stringify(detail) : ''}`); c ? pass++ : fail++ }

const ROOT = 'C:/Users/homem/OneDrive/바탕 화면/tournament/phase2-frontend'
const { createClient } = createRequire(ROOT + '/package.json')('@supabase/supabase-js')
const E = {}
readFileSync(ROOT + '/.env.local', 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).forEach(l => { const i = l.indexOf('='); if (i > 0 && l.trim()[0] !== '#') E[l.slice(0, i).trim()] = l.slice(i + 1).trim().replace(/^["']|["']$/g, '') })
const anon = createClient(E.NEXT_PUBLIC_SUPABASE_URL, E.NEXT_PUBLIC_SUPABASE_ANON_KEY, { auth: { persistSession: false } })

async function deleteEvent(eventId) {
  const ids = async t => ((await svc.from(t).select('id').eq('event_id', eventId)).data || []).map(r => r.id)
  const teamIds = await ids('teams'), groupIds = await ids('groups')
  const ops = [
    groupIds.length && (() => svc.from('group_members').delete().in('group_id', groupIds)),
    () => svc.from('bracket_nodes').delete().eq('event_id', eventId),
    () => svc.from('audit_log').delete().eq('event_id', eventId),
    () => svc.from('matches').delete().eq('event_id', eventId),
    () => svc.from('groups').delete().eq('event_id', eventId),
    teamIds.length && (() => svc.from('team_pins').delete().in('team_id', teamIds)),
    () => svc.from('teams').delete().eq('event_id', eventId),
    () => svc.from('group_settings').delete().eq('event_id', eventId),
    () => svc.from('divisions').delete().eq('event_id', eventId),
    () => svc.from('event_secrets').delete().eq('event_id', eventId),
  ].filter(Boolean)
  for (const op of ops) { try { await op() } catch {} }
  const { error } = await svc.from('events').delete().eq('id', eventId)
  return error?.message || null
}
async function cleanup() {
  const { data } = await svc.from('events').select('id, name').like('name', `${PREFIX}%`)
  for (const e of data || []) { const err = await deleteEvent(e.id); console.log(err ? `❌ ${e.name}: ${err}` : `삭제: ${e.name}`) }
  const { data: left } = await svc.from('events').select('id').like('name', `${PREFIX}%`)
  return (left || []).length
}
async function makeEvent() {
  const { data: tmpl } = await svc.from('events').select('*').eq('event_type', 'individual').limit(1).single()
  const row = { ...tmpl }
  for (const k of ['id', 'created_at', 'updated_at']) delete row[k]
  Object.assign(row, { name: PREFIX + 'individual', event_key: 'sim-048-' + Date.now(), status: 'preparing', date: DATE })   // 준비중 = 비공개
  for (const k of ['master_pin_hash', 'app_a_event_id', 'court_zones']) if (k in row) row[k] = null
  if ('app_a_connected' in row) row.app_a_connected = false
  if ('auto_fill_courts' in row) row.auto_fill_courts = false
  return must(await svc.from('events').insert(row).select().single(), '대회 생성')
}
async function division(ev, name, order, n, withFinals) {
  const div = must(await svc.from('divisions').insert({ event_id: ev.id, name, sort_order: order, match_date: DATE }).select().single(), '부서')
  must(await svc.from('teams').insert(Array.from({ length: n }, (_, i) => ({
    event_id: ev.id, division_id: div.id, division_name: name, team_num: `${name}-${i + 1}`, team_key: `${div.id}|${i + 1}|`,
    team_name: `${name}${i + 1}`, player1_name: `${name}${i + 1}`, p1_club: `클럽${i + 1}`, player2_name: '',
  }))).select('id'), '팀')
  must(await svc.rpc('rpc_generate_groups', { p_event_id: ev.id, p_division_id: div.id, p_group_size: 3 }), '조편성')
  must(await svc.rpc('rpc_generate_group_matches', { p_event_id: ev.id, p_division_id: div.id }), '조별 경기')
  if (withFinals) must(await svc.rpc('rpc_generate_tournament', { p_event_id: ev.id, p_division_id: div.id, p_advance_per_group: 2, p_allow_tbd: true }), '본선')
  return div
}
const state = async div => {
  const groups = must(await svc.from('groups').select('id, group_label, group_num').eq('division_id', div.id).order('group_num'), '조')
  const gm = must(await svc.from('group_members').select('group_id, team_id, seq').eq('division_id', div.id), '조원')
  const ms = must(await svc.from('matches').select('id, match_num, stage, round, slot, group_id, team_a_id, team_b_id, score, winner_team_id, status, court, court_order').eq('division_id', div.id).order('slot'), '경기')
  const teams = must(await svc.from('teams').select('id, team_name, group_id, withdrawn_at').eq('division_id', div.id), '팀')
  return {
    groups, gm, ms, teams,
    members: g => gm.filter(x => x.group_id === g.id).sort((a, b) => a.seq - b.seq).map(x => x.team_id),
    gmatches: g => ms.filter(m => m.stage === 'GROUP' && m.group_id === g.id),
    of: id => ms.filter(m => m.team_a_id === id || m.team_b_id === id),
    team: id => teams.find(t => t.id === id),
  }
}
const pairsOk = (s, g) => {
  const mem = s.members(g), ms = s.gmatches(g), want = mem.length * (mem.length - 1) / 2
  const keys = new Set(ms.map(m => [m.team_a_id, m.team_b_id].sort().join('|')))
  return ms.length === want && keys.size === want && ms.every(m => mem.includes(m.team_a_id) && mem.includes(m.team_b_id))
}
const finish = async (m, w, score = '6:2') => must(await svc.from('matches').update({ status: 'FINISHED', score: m.team_a_id === w ? score : score.split(':').reverse().join(':'), winner_team_id: w, ended_at: new Date().toISOString() }).eq('id', m.id), '결과')
const errOf = r => r.error?.message || null

async function main() {
  console.log('\n0. 적용 확인 · 권한')
  ok(!(await svc.from('teams').select('id, withdrawn_at').limit(1)).error, 'teams.withdrawn_at 칸이 있다')
  const z = '00000000-0000-0000-0000-000000000000'
  for (const [fn, args] of [['rpc_team_withdraw', { p_team_id: z }], ['rpc_team_move_group', { p_team_id: z, p_to_group_id: z }], ['rpc_team_withdraw_cancel', { p_team_id: z }],
    ['_team_move_group', { p_team_id: z, p_to_group_id: z, p_apply: false }], ['_match_brief', { p_match_id: z, p_team_id: z }]]) {
    const r = await anon.rpc(fn, args)
    ok(!!r.error && !/찾을 수 없/.test(r.error.message), `비로그인은 ${fn} 을 못 쓴다`, r.error?.message || r.data)
  }
  ok(/찾을 수 없/.test(errOf(await svc.rpc('rpc_team_withdraw', { p_team_id: z })) || ''), '함수가 실제로 동작한다 (없는 팀 → 안내)')

  const ev = await makeEvent()
  const numsUnique = async () => { const a = must(await svc.from('matches').select('match_num, slot').eq('event_id', ev.id), '번호'); return new Set(a.map(x => x.match_num)).size === a.length && new Set(a.map(x => x.slot)).size === a.length }

  console.log('\n1. 대회 전 기권 + 다른 조에서 한 팀 옮겨 오기 (가부 9팀 · 3팀 조 3개)')
  const A = await division(ev, '가부', 1, 9, false)
  let s = await state(A)
  const [g1, g2, g3] = s.groups
  const wd = s.members(g1)[0], mv = s.members(g2)[2]
  must(await svc.from('matches').update({ court: '시험-1', court_order: 1 }).eq('id', s.gmatches(g1).find(m => m.team_a_id !== wd && m.team_b_id !== wd).id), '코트')
  s = await state(A)
  const before = JSON.stringify([s.gm, s.ms])
  let r = await svc.rpc('rpc_team_withdraw', { p_team_id: wd })
  ok(!r.error && r.data.applied === false && r.data.remove_from_group === true && r.data.delete.length === 2 && r.data.group_size_after === 2 && r.data.move_candidates.length === 6, '미리 보기: 조에서 빠짐 · 없어질 경기 2 · 옮겨 올 후보 6팀', r.error?.message || r.data)
  r = await svc.rpc('rpc_team_withdraw', { p_team_id: wd, p_move_team_id: mv })
  ok(!r.error && r.data.move && r.data.move.removed.length === 2 && r.data.move.created.length === 2 && r.data.move.from_left === 2 && r.data.move.to_size === 3, '미리 보기(옮겨 오기): 옛 조 경기 2 삭제 · 새 경기 2 · 상대에 기권 팀 없음', r.error?.message || r.data)
  s = await state(A)
  ok(JSON.stringify([s.gm, s.ms]) === before, '미리 보기는 아무것도 바꾸지 않는다')
  r = await svc.rpc('rpc_team_withdraw', { p_team_id: wd, p_apply: true, p_move_team_id: mv })
  ok(!r.error && r.data.applied === true, '기권 + 옮겨 오기 처리', r.error?.message)
  s = await state(A)
  ok(!!s.team(wd).withdrawn_at && s.team(wd).group_id === null && s.of(wd).length === 0 && !s.gm.some(x => x.team_id === wd), '기권 팀: 표시됨 · 조 없음 · 경기 없음 · 팀은 남음')
  ok(s.members(g1).length === 3 && s.members(g1).includes(mv) && s.team(mv).group_id === g1.id && pairsOk(s, g1), `${g1.group_label}: 다시 3팀 · 경기 3개 맞음`, s.gmatches(g1).length)
  ok(s.members(g2).length === 2 && pairsOk(s, g2), `${g2.group_label}: 2팀 · 경기 1개`, s.gmatches(g2).length)
  ok(pairsOk(s, g3) && s.gmatches(g3).length === 3, `${g3.group_label}: 그대로`)
  ok(await numsUnique(), '경기 번호 · 순번 겹침 없음')
  ok(s.gmatches(g1).filter(m => m.court).length === 1, '남은 경기의 코트 배정은 그대로')
  const logs = must(await svc.from('audit_log').select('action').eq('event_id', ev.id), '기록')
  ok(logs.some(l => l.action === 'team_withdraw'), '처리 기록이 남는다')

  console.log('\n2. 조 이동')
  const t3 = s.members(g3)
  r = await svc.rpc('rpc_team_move_group', { p_team_id: t3[0], p_to_group_id: g2.id, p_apply: true })
  s = await state(A)
  ok(!r.error && s.members(g2).length === 3 && pairsOk(s, g2) && s.members(g3).length === 2 && pairsOk(s, g3), `${g3.group_label} → ${g2.group_label}: 양쪽 조 경기 맞음`, r.error?.message)
  r = await svc.rpc('rpc_team_move_group', { p_team_id: t3[1], p_to_group_id: g2.id, p_apply: true })
  ok(/한 팀만 남/.test(errOf(r) || ''), '옮기면 옛 조에 한 팀만 남는 경우 거절', errOf(r) || r.data)
  r = await svc.rpc('rpc_team_move_group', { p_team_id: wd, p_to_group_id: g3.id, p_apply: true })
  ok(/기권 처리된/.test(errOf(r) || ''), '기권 팀은 조 이동 거절', errOf(r) || r.data)
  ok(await numsUnique(), '경기 번호 · 순번 겹침 없음')

  console.log('\n3. 기권 취소 → 다시 조에 넣기')
  r = await svc.rpc('rpc_team_withdraw_cancel', { p_team_id: wd })
  ok(!r.error, '경기 없는 기권 팀은 취소된다', errOf(r))
  r = await svc.rpc('rpc_team_move_group', { p_team_id: wd, p_to_group_id: g3.id, p_apply: true })
  s = await state(A)
  ok(!r.error && !s.team(wd).withdrawn_at && s.members(g3).length === 3 && pairsOk(s, g3), `조 없는 팀을 ${g3.group_label}에 넣음 · 경기 3개`, errOf(r))

  console.log('\n4. 대회 당일 기권 — 예선 (나부 6팀 · 조 2개 · 본선 미리 생성)')
  const B = await division(ev, '나부', 2, 6, true)
  s = await state(B)
  const [h1, h2] = s.groups
  const [x, y, w] = s.members(h1)
  const mXY = s.gmatches(h1).find(m => [m.team_a_id, m.team_b_id].includes(x) && [m.team_a_id, m.team_b_id].includes(y))
  await finish(mXY, y)
  r = await svc.rpc('rpc_team_withdraw', { p_team_id: x })
  ok(!r.error && r.data.played === true && r.data.remove_from_group === false && r.data.walkover.length === 1 && r.data.delete.length === 0 && r.data.move_candidates.length === 0, '미리 보기: 뛴 팀 → 조에 남음 · 남은 경기 1개 상대 승', r.error?.message || r.data)
  ok(/함께 할 수 없/.test(errOf(await svc.rpc('rpc_team_withdraw', { p_team_id: x, p_move_team_id: s.members(h2)[0] })) || ''), '뛴 팀 기권에는 옮겨 오기 거절')
  r = await svc.rpc('rpc_team_withdraw', { p_team_id: x, p_apply: true })
  s = await state(B)
  const mXW = s.gmatches(h1).find(m => [m.team_a_id, m.team_b_id].includes(x) && [m.team_a_id, m.team_b_id].includes(w))
  ok(!r.error && mXW.status === 'FINISHED' && mXW.score === 'w.o' && mXW.winner_team_id === w, '남은 예선 경기: 상대 승 w.o 로 끝남', errOf(r) || mXW)
  ok(s.gmatches(h1).find(m => m.id === mXY.id).score !== 'w.o' && s.members(h1).includes(x) && !!s.team(x).withdrawn_at, '끝난 결과 유지 · 조에 남음 · 기권 표시')
  ok(/끝난 경기가 있는/.test(errOf(await svc.rpc('rpc_team_withdraw_cancel', { p_team_id: x })) || ''), '경기가 있는 기권 팀은 취소 거절')
  ok(/이미 기권/.test(errOf(await svc.rpc('rpc_team_withdraw', { p_team_id: x, p_apply: true })) || ''), '두 번 기권 거절')

  console.log('\n5. 예선을 끝내면 본선이 정상으로 채워지는가 (실서버 자동 동작)')
  s = await state(B)
  for (const g of s.groups) for (const m of s.gmatches(g).filter(m => m.status !== 'FINISHED')) {
    const mem = s.members(g); await finish(m, mem.indexOf(m.team_a_id) > mem.indexOf(m.team_b_id) ? m.team_a_id : m.team_b_id)   // 뒤 순번이 이김 → 순위 분명
  }
  s = await state(B)
  const fin = s.ms.filter(m => m.stage === 'FINALS')
  const semis = fin.filter(m => m.round !== '결승'), final = fin.find(m => m.round === '결승')
  const seated = semis.flatMap(m => [m.team_a_id, m.team_b_id]).filter(Boolean)
  ok(semis.length === 2 && seated.length === 4 && new Set(seated).size === 4, '4강 네 자리가 모두 채워짐', fin.map(m => [m.round, !!m.team_a_id, !!m.team_b_id]))
  ok(!seated.includes(x), '기권 팀(조 3위)은 본선에 안 올라감')

  console.log('\n6. 대회 당일 기권 — 본선')
  const sf = semis[0], out = sf.team_a_id, opp = sf.team_b_id
  r = await svc.rpc('rpc_team_withdraw', { p_team_id: out })
  ok(!r.error && r.data.walkover.length === 1 && r.data.walkover[0].stage === 'FINALS' && r.data.remove_from_group === false, '미리 보기: 4강 1경기 상대 승', r.error?.message || r.data)
  r = await svc.rpc('rpc_team_withdraw', { p_team_id: out, p_apply: true })
  s = await state(B)
  const sf2 = s.ms.find(m => m.id === sf.id), final2 = s.ms.find(m => m.id === final.id)
  ok(!r.error && sf2.status === 'FINISHED' && sf2.score === 'w.o' && sf2.winner_team_id === opp, '4강: 상대 승 w.o', errOf(r) || sf2)
  ok([final2.team_a_id, final2.team_b_id].includes(opp) && ![final2.team_a_id, final2.team_b_id].includes(out), '상대가 결승으로 올라감 · 기권 팀은 안 올라감', final2)
  ok(final2.status !== 'FINISHED', '결승은 건드리지 않음')
  ok(s.of(out).every(m => m.status === 'FINISHED'), '기권 팀에게 남은 경기 없음')
  ok(await numsUnique(), '경기 번호 · 순번 겹침 없음')
}

const mode = process.argv[2]
if (mode === 'cleanup') { await cleanup(); process.exit(0) }
try { await main() } catch (e) { console.error('💥', e.stack || e.message); fail++ }
finally { const left = await cleanup(); ok(left === 0, '임시 대회가 남지 않았다', left) }
console.log(`\n결과: ${pass} 통과 / ${fail} 실패`)
process.exit(fail ? 1 : 0)
