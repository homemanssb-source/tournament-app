// 049 실서버 확인: 임시 단체전 대회를 만들어 클럽 불참·조 이동을 실제 함수·트리거와 함께 돌려 보고 지운다.
//   node scripts/sim-049-live.mjs          → 검사 후 삭제
//   node scripts/sim-049-live.mjs cleanup  → 남은 임시 대회 삭제
import { createRequire } from 'module'
import { readFileSync } from 'fs'
import { svc, must } from './sim-hyeophoe/common.mjs'
const PREFIX = '__TEST_SIM_049_'
let pass = 0, fail = 0, eventId = null
const ok = (c, msg, detail) => { console.log(`   ${c ? '✅' : '❌'} ${msg}${!c && detail !== undefined ? '  → ' + JSON.stringify(detail) : ''}`); c ? pass++ : fail++ }

const ROOT = 'C:/Users/homem/OneDrive/바탕 화면/tournament/phase2-frontend'
const { createClient } = createRequire(ROOT + '/package.json')('@supabase/supabase-js')
const E = {}
readFileSync(ROOT + '/.env.local', 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).forEach(l => { const i = l.indexOf('='); if (i > 0 && l.trim()[0] !== '#') E[l.slice(0, i).trim()] = l.slice(i + 1).trim().replace(/^["']|["']$/g, '') })
const anon = createClient(E.NEXT_PUBLIC_SUPABASE_URL, E.NEXT_PUBLIC_SUPABASE_ANON_KEY, { auth: { persistSession: false } })

async function deleteEvent(id) {
  const tieIds = (await svc.from('ties').select('id').eq('event_id', id)).data?.map(r => r.id) || []
  const clubIds = (await svc.from('clubs').select('id').eq('event_id', id)).data?.map(r => r.id) || []
  for (let i = 0; i < tieIds.length; i += 80) {
    await svc.from('tie_rubbers').delete().in('tie_id', tieIds.slice(i, i + 80))
    await svc.from('team_lineups').delete().in('tie_id', tieIds.slice(i, i + 80))
  }
  await svc.from('ties').delete().eq('event_id', id)
  await svc.from('team_standings').delete().eq('event_id', id)
  await svc.from('groups').delete().eq('event_id', id)
  await svc.from('audit_log').delete().eq('event_id', id)
  if (clubIds.length) { await svc.from('club_members').delete().in('club_id', clubIds); await svc.from('club_pins').delete().in('club_id', clubIds) }
  await svc.from('clubs').delete().eq('event_id', id)
  await svc.from('divisions').delete().eq('event_id', id)
  await svc.from('event_secrets').delete().eq('event_id', id)
  const { error } = await svc.from('events').delete().eq('id', id)
  return error?.message || null
}
async function cleanup() {
  const { data } = await svc.from('events').select('id, name').like('name', `${PREFIX}%`)
  for (const e of data || []) { const err = await deleteEvent(e.id); console.log(err ? `❌ ${e.name}: ${err}` : `삭제: ${e.name}`) }
  const { data: left } = await svc.from('events').select('id').like('name', `${PREFIX}%`)
  return (left || []).length
}

const errOf = r => r.error?.message || null
const state = async div => {
  const groups = must(await svc.from('groups').select('id, group_label, group_num').eq('division_id', div.id).order('group_num'), '조')
  const clubs = must(await svc.from('clubs').select('id, name, withdrawn_at').eq('division_id', div.id), '클럽')
  const st = must(await svc.from('team_standings').select('group_id, club_id, played, won, lost, rank').in('club_id', clubs.map(c => c.id)), '순위표')
  const ties = must(await svc.from('ties').select('id, round, group_id, tie_order, bracket_position, club_a_id, club_b_id, rubber_count, status, is_bye, winning_club_id, club_a_rubbers_won, club_b_rubbers_won, court_number, court_order').eq('division_id', div.id), '대전')
  const rub = []
  for (let i = 0; i < ties.length; i += 80) rub.push(...must(await svc.from('tie_rubbers').select('tie_id, rubber_number, status, is_walkover, winning_club_id, set1_a, set1_b').in('tie_id', ties.slice(i, i + 80).map(t => t.id)), '복식'))
  return {
    groups, clubs, st, ties, rub,
    members: g => st.filter(x => x.group_id === g.id).map(x => x.club_id),
    gties: g => ties.filter(t => t.round === 'group' && t.group_id === g.id),
    of: id => ties.filter(t => t.club_a_id === id || t.club_b_id === id),
    rubs: t => rub.filter(r => r.tie_id === t.id).sort((a, b) => a.rubber_number - b.rubber_number),
    club: id => clubs.find(c => c.id === id),
  }
}
// 조의 구성과 대전이 맞는지: 클럽 n → 대전 n(n-1)/2, 쌍이 모두 다르고 모두 조원, 대전마다 복식 칸 = rubber_count
const groupOk = (s, g) => {
  const mem = s.members(g), ts = s.gties(g), want = mem.length * (mem.length - 1) / 2
  const keys = new Set(ts.map(t => [t.club_a_id, t.club_b_id].sort().join('|')))
  return ts.length === want && keys.size === want && ts.every(t => mem.includes(t.club_a_id) && mem.includes(t.club_b_id) && s.rubs(t).length === t.rubber_count)
    && new Set(ts.map(t => t.tie_order)).size === ts.length
}
// 대전을 winner 승으로 진행 (실제 점수 입력 함수 사용)
async function play(tie, winner) {
  const rs = must(await svc.from('tie_rubbers').select('id, rubber_number').eq('tie_id', tie.id).order('rubber_number'), '복식')
  const winA = winner === tie.club_a_id
  for (const r of rs) {
    const t = must(await svc.from('ties').select('status').eq('id', tie.id).single(), '상태')
    if (t.status === 'completed') break
    const res = must(await svc.rpc('rpc_admin_record_score', { p_rubber_id: r.id, p_set1_a: winA ? 6 : 2, p_set1_b: winA ? 2 : 6 }), '점수')
    if (!res.success) throw new Error('점수: ' + res.error)
  }
}
async function division(name, order, n, groupCount) {
  const div = must(await svc.from('divisions').insert({ event_id: eventId, name, sort_order: order }).select().single(), '부서')
  must(await svc.from('clubs').insert(Array.from({ length: n }, (_, i) => ({ event_id: eventId, division_id: div.id, name: `${name}${String(i + 1).padStart(2, '0')}` }))), '클럽')
  if (groupCount) {
    const g = must(await svc.rpc('rpc_create_team_groups', { p_event_id: eventId, p_group_count: groupCount, p_group_size: 3, p_division_id: div.id }), '조편성')
    if (!g.success) throw new Error('조편성: ' + g.error)
  }
  return div
}

async function main() {
  console.log('\n0. 적용 확인 · 권한')
  ok(!(await svc.from('clubs').select('id, withdrawn_at').limit(1)).error, 'clubs.withdrawn_at 칸이 있다')
  const z = '00000000-0000-0000-0000-000000000000'
  for (const [fn, args] of [['rpc_club_withdraw', { p_club_id: z }], ['rpc_club_move_group', { p_club_id: z, p_to_group_id: z }], ['rpc_club_withdraw_cancel', { p_club_id: z }],
    ['_club_move_group', { p_club_id: z, p_to_group_id: z, p_apply: false }], ['_club_make_rubbers', { p_tie_id: z }], ['_tie_brief', { p_tie_id: z, p_club_id: z }], ['_club_tie_started', { p_tie_id: z }]]) {
    const r = await anon.rpc(fn, args)
    ok(!!r.error && !/찾을 수 없습니다/.test(r.error.message), `비로그인은 ${fn} 을 못 쓴다`, r.error?.message || r.data)
  }
  ok(/찾을 수 없/.test(errOf(await svc.rpc('rpc_club_withdraw', { p_club_id: z })) || ''), '함수가 실제로 동작한다 (없는 클럽 → 안내)')

  const name = PREFIX + Date.now()
  eventId = must(await svc.from('events').insert({
    name, event_key: name.toLowerCase(), date: '2026-01-11', location: 'TEST',
    status: 'preparing', event_type: 'team', team_format: 'group_tournament', team_rubber_count: 3,
    team_sets_per_rubber: 1, allow_player_reuse: true, lineup_mode: 'admin_only', team_match_type: '3_doubles',
  }).select().single(), '대회 생성').id

  console.log('\n1. 대회 전 불참 + 다른 조에서 한 클럽 옮겨 오기 (가부 9클럽 · 3클럽 조 3개)')
  const A = await division('가부', 1, 9, 3)
  let s = await state(A)
  const [g1, g2, g3] = s.groups
  ok(s.groups.length === 3 && s.groups.every(g => s.members(g).length === 3 && groupOk(s, g)), '시작: 조 3개 · 각 3클럽 · 대전 3개씩', s.groups.map(g => s.members(g).length))
  const wd = s.members(g1)[0], mv = s.members(g2)[0]
  const keepTie = s.gties(g1).find(t => t.club_a_id !== wd && t.club_b_id !== wd)
  must(await svc.from('ties').update({ court_number: 7, court_order: 1 }).eq('id', keepTie.id), '코트')
  s = await state(A)
  const before = JSON.stringify([s.st, s.ties, s.rub])
  let r = await svc.rpc('rpc_club_withdraw', { p_club_id: wd })
  ok(!r.error && r.data.applied === false && r.data.remove_from_group === true && r.data.delete.length === 2 && r.data.group_size_after === 2 && r.data.move_candidates.length === 6, '미리 보기: 조에서 빠짐 · 없어질 대전 2 · 옮겨 올 후보 6클럽', r.error?.message || r.data)
  r = await svc.rpc('rpc_club_withdraw', { p_club_id: wd, p_move_club_id: mv })
  ok(!r.error && r.data.move && r.data.move.removed.length === 2 && r.data.move.created.length === 2 && r.data.move.from_left === 2 && r.data.move.to_size === 3, '미리 보기(옮겨 오기): 옛 조 대전 2 삭제 · 새 대전 2', r.error?.message || r.data)
  s = await state(A)
  ok(JSON.stringify([s.st, s.ties, s.rub]) === before, '미리 보기는 아무것도 바꾸지 않는다')
  r = await svc.rpc('rpc_club_withdraw', { p_club_id: wd, p_apply: true, p_move_club_id: mv })
  ok(!r.error && r.data.applied === true, '불참 + 옮겨 오기 처리', errOf(r))
  s = await state(A)
  ok(!!s.club(wd).withdrawn_at && s.of(wd).length === 0 && !s.st.some(x => x.club_id === wd), '불참 클럽: 표시됨 · 조 없음 · 대전 없음 · 클럽은 남음')
  ok(s.members(g1).length === 3 && s.members(g1).includes(mv) && groupOk(s, g1), `${g1.group_label}: 다시 3클럽 · 대전 3개 · 복식 칸 맞음`, s.gties(g1).length)
  ok(s.members(g2).length === 2 && groupOk(s, g2), `${g2.group_label}: 2클럽 · 대전 1개`, s.gties(g2).length)
  ok(groupOk(s, g3) && s.gties(g3).length === 3, `${g3.group_label}: 그대로`)
  ok(s.ties.find(t => t.id === keepTie.id)?.court_number == 7, '남은 대전의 코트 배정은 그대로')
  ok(s.rub.every(x => s.ties.some(t => t.id === x.tie_id)), '주인 없는 복식 칸 없음')
  ok((must(await svc.from('audit_log').select('action').eq('event_id', eventId), '기록')).some(l => l.action === 'club_withdraw'), '처리 기록이 남는다')

  console.log('\n2. 조 이동')
  const t3 = s.members(g3)
  r = await svc.rpc('rpc_club_move_group', { p_club_id: t3[0], p_to_group_id: g2.id, p_apply: true })
  s = await state(A)
  ok(!r.error && s.members(g2).length === 3 && groupOk(s, g2) && s.members(g3).length === 2 && groupOk(s, g3), `${g3.group_label} → ${g2.group_label}: 양쪽 조 대전 맞음`, errOf(r))
  ok(/한 클럽만 남/.test(errOf(await svc.rpc('rpc_club_move_group', { p_club_id: t3[1], p_to_group_id: g2.id, p_apply: true })) || ''), '옮기면 옛 조에 한 클럽만 남는 경우 거절')
  ok(/불참 처리된/.test(errOf(await svc.rpc('rpc_club_move_group', { p_club_id: wd, p_to_group_id: g3.id, p_apply: true })) || ''), '불참 클럽은 조 이동 거절')

  console.log('\n3. 불참 취소 → 다시 조에 넣기')
  r = await svc.rpc('rpc_club_withdraw_cancel', { p_club_id: wd })
  ok(!r.error, '대전 없는 불참 클럽은 취소된다', errOf(r))
  r = await svc.rpc('rpc_club_move_group', { p_club_id: wd, p_to_group_id: g3.id, p_apply: true })
  s = await state(A)
  ok(!r.error && !s.club(wd).withdrawn_at && s.members(g3).length === 3 && groupOk(s, g3), `조 없는 클럽을 ${g3.group_label}에 넣음 · 대전 3개`, errOf(r))

  console.log('\n4. 대회 당일 불참 — 예선 (나부 6클럽 · 조 2개 · 본선 미리 생성)')
  const B = await division('나부', 2, 6, 2)
  const gen = must(await svc.rpc('rpc_generate_team_tournament_v2', { p_event_id: eventId, p_division_id: B.id, p_advance_per_group: 2, p_allow_tbd: true }), '본선')
  ok(gen.success, '본선 미리 생성', gen)
  s = await state(B)
  const [h1, h2] = s.groups
  const [x, y, w] = s.members(h1)
  const pair = (a, b) => s.ties.find(t => t.round === 'group' && [t.club_a_id, t.club_b_id].includes(a) && [t.club_a_id, t.club_b_id].includes(b))
  await play(pair(x, y), y)
  r = await svc.rpc('rpc_club_withdraw', { p_club_id: x })
  ok(!r.error && r.data.played === true && r.data.remove_from_group === false && r.data.walkover.length === 1 && r.data.delete.length === 0 && r.data.move_candidates.length === 0, '미리 보기: 뛴 클럽 → 조에 남음 · 남은 대전 1개 상대 승', r.error?.message || r.data)
  ok(/함께 할 수 없/.test(errOf(await svc.rpc('rpc_club_withdraw', { p_club_id: x, p_move_club_id: s.members(h2)[0] })) || ''), '뛴 클럽 불참에는 옮겨 오기 거절')
  r = await svc.rpc('rpc_club_withdraw', { p_club_id: x, p_apply: true })
  s = await state(B)
  const tXW = pair(x, w), tXY = pair(x, y)
  ok(!r.error && tXW.status === 'completed' && tXW.winning_club_id === w && s.rubs(tXW).length === 3 && s.rubs(tXW).every(q => q.is_walkover && q.winning_club_id === w), '남은 예선 대전: 복식 3개 모두 상대 승 w.o 로 끝남', errOf(r) || tXW)
  ok(tXY.winning_club_id === y && s.rubs(tXY).every(q => !q.is_walkover) && s.members(h1).includes(x) && !!s.club(x).withdrawn_at, '끝난 결과 유지 · 조에 남음 · 불참 표시')
  const sx = s.st.find(q => q.club_id === x), sw = s.st.find(q => q.club_id === w)
  ok(sx.played === 2 && sx.lost === 2 && sw.won === 1, '순위표에 w.o 가 승·패로 반영됨', { sx, sw })
  ok(/끝난 대전이 있는/.test(errOf(await svc.rpc('rpc_club_withdraw_cancel', { p_club_id: x })) || ''), '대전이 있는 불참 클럽은 취소 거절')
  ok(/이미 불참/.test(errOf(await svc.rpc('rpc_club_withdraw', { p_club_id: x, p_apply: true })) || ''), '두 번 불참 거절')

  console.log('\n5. 예선을 끝내면 본선이 정상으로 채워지는가 (실서버 자동 동작)')
  for (const t of s.ties.filter(t => t.round === 'group' && t.status !== 'completed')) await play(t, t.club_a_id)
  s = await state(B)
  const ko = s.ties.filter(t => t.round !== 'group')
  const semis = ko.filter(t => t.round === 'semi'), final = ko.find(t => t.round === 'final')
  const seated = semis.flatMap(t => [t.club_a_id, t.club_b_id]).filter(Boolean)
  ok(semis.length === 2 && seated.length === 4 && new Set(seated).size === 4, '4강 네 자리가 모두 채워짐', ko.map(t => [t.round, !!t.club_a_id, !!t.club_b_id]))
  ok(!seated.includes(x), '불참 클럽(조 3위)은 본선에 안 올라감')

  console.log('\n6. 대회 당일 불참 — 본선')
  const sf = semis[0], out = sf.club_a_id, opp = sf.club_b_id
  r = await svc.rpc('rpc_club_withdraw', { p_club_id: out })
  ok(!r.error && r.data.walkover.length === 1 && r.data.walkover[0].round === 'semi' && r.data.remove_from_group === false, '미리 보기: 4강 1대전 상대 승', r.error?.message || r.data)
  r = await svc.rpc('rpc_club_withdraw', { p_club_id: out, p_apply: true })
  s = await state(B)
  const sf2 = s.ties.find(t => t.id === sf.id), final2 = s.ties.find(t => t.id === final.id)
  ok(!r.error && sf2.status === 'completed' && sf2.winning_club_id === opp && s.rubs(sf2).length === 3 && s.rubs(sf2).every(q => q.is_walkover), '4강: 상대 승 w.o', errOf(r) || sf2)
  ok([final2.club_a_id, final2.club_b_id].includes(opp) && ![final2.club_a_id, final2.club_b_id].includes(out), '상대가 결승으로 올라감 · 불참 클럽은 안 올라감', final2)
  ok(final2.status !== 'completed', '결승은 건드리지 않음')
  ok(s.of(out).every(t => t.status === 'completed' || t.status === 'bye'), '불참 클럽에게 남은 대전 없음')

  console.log('\n7. 풀리그 부서 (다부 3클럽)')
  const C = await division('다부', 3, 3, 0)
  const fl = must(await svc.rpc('rpc_generate_full_league', { p_event_id: eventId, p_division_id: C.id }), '풀리그')
  ok(fl.success, '풀리그 생성', fl)
  s = await state(C)
  const lc = s.clubs[0].id
  r = await svc.rpc('rpc_club_withdraw', { p_club_id: lc })
  ok(!r.error && r.data.is_league === true && r.data.delete.length === 2 && r.data.move_candidates.length === 0, '미리 보기: 풀리그 대전 2 삭제 · 옮겨 오기 없음', r.error?.message || r.data)
  r = await svc.rpc('rpc_club_withdraw', { p_club_id: lc, p_apply: true })
  s = await state(C)
  ok(!r.error && s.ties.length === 1 && s.st.length === 2 && !!s.club(lc).withdrawn_at && s.rubs(s.ties[0]).length === 3, '풀리그: 대전 1개 · 순위표 2클럽 · 불참 표시', errOf(r) || { ties: s.ties.length, st: s.st.length })
}

const mode = process.argv[2]
if (mode === 'cleanup') { await cleanup(); process.exit(0) }
try { await main() } catch (e) { console.error('💥', e.stack || e.message); fail++ }
finally { const left = await cleanup(); ok(left === 0, '임시 대회가 남지 않았다', left) }
console.log(`\n결과: ${pass} 통과 / ${fail} 실패`)
process.exit(fail ? 1 : 0)
