// ============================================================
// 대회 전 점검 — 자료 읽기 (서버 전용, 읽기만 함)
// src/lib/precheck-load.ts
//
// svc  = 대회 앱 service_role 클라이언트 (PIN 표를 읽어야 해서 서버에서만)
// appA = 앱A 클라이언트 (연동된 대회만, 없으면 null)
// 여기서 읽은 PIN 은 runPrecheck 안에서 비교에만 쓰이고 응답으로 나가지 않는다.
// import 는 타입만 — scripts/test-precheck.mjs 가 이 파일을 떼어 실행한다.
// ============================================================
import type { PrecheckInput } from './precheck'

type Client = { from: (table: string) => any }

// 1000행 제한을 넘겨 끝까지 읽는다
async function all(make: () => any): Promise<any[]> {
  const rows: any[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await make().range(from, from + 999)
    if (error) throw new Error(error.message)
    rows.push(...(data || []))
    if (!data || data.length < 1000) return rows
  }
}
// id 목록이 길면 URL 이 넘치므로 나눠서
async function byIds(svc: Client, table: string, cols: string, col: string, ids: string[]): Promise<any[]> {
  const rows: any[] = []
  for (let i = 0; i < ids.length; i += 100) {
    const part = ids.slice(i, i + 100)
    rows.push(...await all(() => svc.from(table).select(cols).in(col, part)))
  }
  return rows
}

export async function loadPrecheckInput(svc: Client, appA: Client | null, eventId: string): Promise<PrecheckInput> {
  const { data: event, error: evErr } = await svc.from('events')
    .select('id,name,date,status,event_type,auto_fill_courts,allow_player_reuse,team_rubber_count,team_match_type,app_a_event_id')
    .eq('id', eventId).single()
  if (evErr || !event) throw new Error('대회를 찾을 수 없습니다.')
  const isTeam = event.event_type === 'team'
  const ev = (t: string, cols: string) => all(() => svc.from(t).select(cols).eq('event_id', eventId))

  const [divisions, venuesRaw, groups, secret] = await Promise.all([
    ev('divisions', 'id,name,match_date,format,allow_empty_order,team_match_type'),
    ev('venues', 'id,name,short_name,courts,court_count,match_date'),
    ev('groups', 'id,division_id,group_label,group_num'),
    svc.from('event_secrets').select('master_pin_hash').eq('event_id', eventId).maybeSingle(),
  ])
  const venuePins = await byIds(svc, 'venue_pins', 'venue_id,pin_plain', 'venue_id', venuesRaw.map(v => v.id))
  const vPin = new Set(venuePins.filter(p => (p.pin_plain || '').trim()).map(p => p.venue_id))
  const venues = venuesRaw.map(v => ({ ...v, hasPin: vPin.has(v.id) }))

  const input: PrecheckInput = {
    event, divisions, venues, groups,
    hasMasterPin: !!(secret as any)?.data?.master_pin_hash,
    teams: [], groupMembers: [], matches: [], clubs: [], clubMembers: [], ties: [], rubberCounts: {}, standings: [], pushIds: [], appA: null,
  }

  if (!isTeam) {
    // withdrawn_at 은 048 에서 생긴 칸 — 아직 없는 DB 에서도 점검이 돌도록 없으면 빼고 다시 읽는다
    const teamCols = 'id,division_id,team_name,player1_name,player2_name,p1_club,p2_club'
    const [teams, groupMembers, matches] = await Promise.all([
      ev('teams', teamCols + ',withdrawn_at').catch(() => ev('teams', teamCols)),
      ev('group_members', 'group_id,team_id'),
      ev('matches', 'id,match_num,division_id,stage,round,slot,group_id,team_a_id,team_b_id,score,status,court,court_order,qualifier_label_a,qualifier_label_b'),
    ])
    const ids = teams.map(t => t.id)
    const pins = await byIds(svc, 'team_pins', 'team_id,pin_plain', 'team_id', ids)
    const pinOf = new Map(pins.map(p => [p.team_id, p.pin_plain]))
    input.teams = teams.map(t => ({ ...t, pin: pinOf.get(t.id) || null }))
    input.groupMembers = groupMembers
    input.matches = matches
    input.pushIds = Array.from(new Set((await byIds(svc, 'push_subscriptions', 'team_id', 'team_id', ids)).map(p => p.team_id)))
  } else {
    const [clubs, ties, standings] = await Promise.all([
      ev('clubs', 'id,name,division_id,captain_name,withdrawn_at').catch(() => ev('clubs', 'id,name,division_id,captain_name')),   // withdrawn_at = 049
      ev('ties', 'id,division_id,group_id,round,bracket_position,club_a_id,club_b_id,rubber_count,status,is_bye,court_number,court_order,club_a_lineup_submitted,club_b_lineup_submitted,qualifier_label_a,qualifier_label_b'),
      ev('team_standings', 'group_id,club_id'),
    ])
    const ids = clubs.map(c => c.id)
    const [pins, members, rubbers, push] = await Promise.all([
      byIds(svc, 'club_pins', 'club_id,captain_pin', 'club_id', ids),
      byIds(svc, 'club_members', 'club_id,name,app_a_member_id', 'club_id', ids),
      byIds(svc, 'tie_rubbers', 'tie_id', 'tie_id', ties.map(t => t.id)),
      byIds(svc, 'push_subscriptions', 'team_id', 'team_id', ids),
    ])
    const pinOf = new Map(pins.map(p => [p.club_id, p.captain_pin]))
    input.clubs = clubs.map(c => ({ ...c, pin: pinOf.get(c.id) || null }))
    input.clubMembers = members
    input.ties = ties
    input.standings = standings
    for (const r of rubbers) input.rubberCounts[r.tie_id] = (input.rubberCounts[r.tie_id] || 0) + 1
    input.pushIds = Array.from(new Set(push.map(p => p.team_id)))
  }

  // 앱A 신청 명단 — 읽기만. 실패해도 나머지 점검은 계속한다.
  if (appA && event.app_a_event_id) {
    try { input.appA = await loadAppA(appA, event.app_a_event_id, isTeam) }
    catch (e: any) { input.appA = { error: e?.message || '앱A 읽기 실패' } }
  }
  return input
}

async function loadAppA(appA: Client, aid: string, isTeam: boolean): Promise<NonNullable<PrecheckInput['appA']>> {
  const divs = await all(() => appA.from('event_divisions').select('division_id,division_name').eq('event_id', aid))
  const dn = new Map(divs.map(d => [d.division_id, d.division_name]))
  if (isTeam) {
    const entries = (await all(() => appA.from('team_event_entries').select('id,club_name,division_id,division_name,status').eq('event_id', aid)))
      .filter(e => ['pending', 'confirmed'].includes(e.status ?? ''))
    const mem = await byIds(appA, 'team_event_members', 'entry_id', 'entry_id', entries.map(e => e.id))
    const n = new Map<string, number>(); mem.forEach(m => n.set(m.entry_id, (n.get(m.entry_id) || 0) + 1))
    return { clubEntries: entries.map(e => ({ division: e.division_name || dn.get(e.division_id) || '부서 없음', club: e.club_name || '', members: n.get(e.id) || 0 })) }
  }
  const entries = (await all(() => appA.from('event_entries').select('division_id,entry_status,cancelled_at,team:teams(member1_id,member2_id)').eq('event_id', aid)))
    .filter(e => e.entry_status === '신청' && !e.cancelled_at)
  const ids = Array.from(new Set(entries.flatMap(e => [e.team?.member1_id, e.team?.member2_id]).filter(Boolean))) as string[]
  // 이름만 필요 — 공개 뷰로 충분하다 (PIN·전화번호는 읽지 않는다)
  const members = await byIds(appA, 'members_public', 'member_id,name', 'member_id', ids)
  const name = new Map(members.map(m => [m.member_id, m.name]))
  return { entries: entries.map(e => ({ division: dn.get(e.division_id) || '부서 없음',
    names: [e.team?.member1_id, e.team?.member2_id].filter(Boolean).map((id: string) => name.get(id) || '(이름 없음)') })) }
}
