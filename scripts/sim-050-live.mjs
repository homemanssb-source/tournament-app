// 050 실서버 확인: 비공개 임시 대회에서 선수 PIN 점수 입력 → 기록이 남는지 보고 지운다. (PIN 값은 출력하지 않음)
//   node scripts/sim-050-live.mjs          → 검사 후 삭제
//   node scripts/sim-050-live.mjs cleanup  → 남은 임시 대회 삭제
import { createRequire } from 'module'
import { readFileSync } from 'fs'
import { svc, must } from './sim-hyeophoe/common.mjs'
const PREFIX = '__TEST_SIM_050_', DATE = '2026-01-11'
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
    () => svc.from('pin_sessions').delete().eq('event_id', eventId),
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
  Object.assign(row, { name: PREFIX + 'individual', event_key: 'sim-050-' + Date.now(), status: 'preparing', date: DATE })   // 준비중 = 비공개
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

async function main() {
  const ev = await makeEvent()
  const div = await division(ev, '시험부', 1, 3, false)
  const teams = must(await svc.from('teams').select('id, team_name').eq('division_id', div.id).order('team_num'), '팀')
  const pin = String(100000 + Math.floor(Math.random() * 900000))
  must(await svc.from('team_pins').upsert({ team_id: teams[0].id, pin_plain: pin }, { onConflict: 'team_id' }).select('team_id'), 'PIN')
  const ms = must(await svc.from('matches').select('id, team_a_id, team_b_id, status').eq('division_id', div.id).eq('stage', 'GROUP').order('slot'), '경기')
  const mine = ms.find(m => m.team_a_id === teams[0].id || m.team_b_id === teams[0].id)

  // 준비중(비공개) 대회는 PIN 로그인이 막혀 있다 → 그 사실을 확인하고, 세션은 직접 만든다
  const login = await anon.rpc('rpc_pin_login', { p_pin_code: pin, p_event_id: ev.id })
  ok(!login.data?.token, '비공개 대회는 PIN 로그인이 안 됨 (임시 대회가 밖에 안 보임)', login.data?.error)
  const token = 'sim050-' + Math.random().toString(36).slice(2) + Date.now()
  must(await svc.from('pin_sessions').insert({ token, team_id: teams[0].id, event_id: ev.id, is_active: true, expires_at: new Date(Date.now() + 600000).toISOString() }).select('team_id'), '세션')

  const core = await anon.rpc('_pin_submit_score_core', { p_token: token, p_match_id: mine.id, p_score: '6:4' })
  ok(!!core.error, '익명은 안쪽 함수(core)를 직접 못 부름', core.data)
  const before = must(await svc.from('matches').select('status, score').eq('id', mine.id).single(), '경기')
  ok(before.status !== 'FINISHED' && !before.score, 'core 직접 호출로는 아무것도 저장되지 않음', before)

  const sub = await anon.rpc('rpc_pin_submit_score', { p_token: token, p_match_id: mine.id, p_score: '6:4', p_winner_id: teams[0].id })
  ok(!sub.error && sub.data?.success === true && sub.data?.score === '6:4', '선수 점수 입력 성공 (결과 모양 예전과 같음)', sub.error?.message || sub.data)
  const after = must(await svc.from('matches').select('status, score, winner_team_id, locked_by_participant, ended_at').eq('id', mine.id).single(), '경기')
  ok(after.status === 'FINISHED' && after.score === '6:4' && after.winner_team_id === teams[0].id && after.locked_by_participant && !!after.ended_at, '경기에 점수·승자·잠금·종료 시각 저장', after)

  const logs = must(await svc.from('audit_log').select('action, actor_type, actor_id, target_table, target_id, details').eq('event_id', ev.id).eq('action', 'pin_submit_score'), '기록')
  ok(logs.length === 1, '기록이 한 줄 남음', logs.length)
  const l = logs[0] || {}
  ok(l.actor_type === 'pin_user' && l.actor_id === teams[0].id && l.target_table === 'matches' && l.target_id === mine.id && l.details?.score === '6:4' && l.details?.winner_team_id === teams[0].id, '기록에 팀·경기·점수·승자가 맞게 들어감', l)

  const again = await anon.rpc('rpc_pin_submit_score', { p_token: token, p_match_id: mine.id, p_score: '6:3' })
  ok(!!again.error && /이미/.test(again.error.message), '끝난 경기 다시 입력은 예전처럼 거절', again.error?.message || again.data)
  const bad = await anon.rpc('rpc_pin_submit_score', { p_token: 'no-such-token', p_match_id: mine.id, p_score: '6:3' })
  ok(!!bad.error && /세션/.test(bad.error.message), '잘못된 토큰은 예전처럼 거절', bad.error?.message || bad.data)
  const other = ms.find(m => m.team_a_id !== teams[0].id && m.team_b_id !== teams[0].id)
  if (other) { const o = await anon.rpc('rpc_pin_submit_score', { p_token: token, p_match_id: other.id, p_score: '6:3' }); ok(!!o.error && /본인 팀/.test(o.error.message), '남의 경기 입력은 예전처럼 거절', o.error?.message || o.data) }
  const n = must(await svc.from('audit_log').select('id').eq('event_id', ev.id).eq('action', 'pin_submit_score'), '기록')
  ok(n.length === 1, '거절된 입력은 기록되지 않음', n.length)
}
const mode = process.argv[2]
if (mode === 'cleanup') { await cleanup(); process.exit(0) }
try { await main() } catch (e) { console.error('💥', e.stack || e.message); fail++ }
finally { const left = await cleanup(); ok(left === 0, '임시 대회가 남지 않았다', left) }
console.log(`\n결과: ${pass} 통과 / ${fail} 실패`)
process.exit(fail ? 1 : 0)
