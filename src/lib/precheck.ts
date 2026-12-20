// ============================================================
// 대회 전 점검 — 계산만 하는 순수 함수 (읽기 전용, DB·네트워크 접근 없음)
// src/lib/precheck.ts
//
// 대회 전날마다 손으로 하던 점검(scripts/sim-hondi/precheck.mjs 등)을 화면으로 옮긴 것.
// 자료는 /api/admin/precheck 가 모아서 넘긴다. 여기서는 아무것도 고치지 않는다.
// import 를 쓰지 않는다 — scripts/test-precheck.mjs 가 이 파일만 떼어 검증한다.
// PIN 값은 받아서 비교만 하고, 결과(문구·목록)에는 절대 넣지 않는다.
// ============================================================

export type CheckLevel = 'fail' | 'warn' | 'ok' | 'info'
export type CheckItem = {
  group: string          // 묶음 이름
  level: CheckLevel
  title: string
  detail?: string
  list?: string[]        // 해당 팀·경기 목록 (화면에서 접었다 폄)
  href?: string
  hrefLabel?: string
}

export type PrecheckInput = {
  event: { id: string; name?: string | null; date?: string | null; status?: string | null; event_type?: string | null
    auto_fill_courts?: boolean | null; allow_player_reuse?: boolean | null; team_rubber_count?: number | null
    team_match_type?: string | null; app_a_event_id?: string | null }
  hasMasterPin: boolean
  divisions: { id: string; name: string; match_date?: string | null; format?: string | null
    allow_empty_order?: boolean | null; team_match_type?: string | null }[]
  venues: { id: string; name: string; short_name?: string | null; courts?: string[] | null; court_count?: number | null
    match_date?: string | null; hasPin: boolean }[]
  // 개인전
  teams: { id: string; division_id: string | null; team_name?: string | null; player1_name?: string | null
    player2_name?: string | null; p1_club?: string | null; p2_club?: string | null; pin?: string | null
    withdrawn_at?: string | null }[]
  groups: { id: string; division_id: string | null; group_label?: string | null; group_num?: number | null }[]
  groupMembers: { group_id: string; team_id: string }[]
  matches: { id: string; match_num?: string | number | null; division_id: string | null; stage?: string | null; round?: string | null
    slot?: number | null; group_id?: string | null; team_a_id?: string | null; team_b_id?: string | null; score?: string | null
    status?: string | null; court?: string | null; court_order?: number | null
    qualifier_label_a?: string | null; qualifier_label_b?: string | null }[]
  // 단체전
  clubs: { id: string; name: string; division_id: string | null; captain_name?: string | null; pin?: string | null; withdrawn_at?: string | null }[]
  clubMembers: { club_id: string; name: string; app_a_member_id?: string | null }[]
  ties: { id: string; division_id: string | null; group_id?: string | null; round?: string | null; bracket_position?: number | null
    club_a_id?: string | null; club_b_id?: string | null; rubber_count?: number | null; status?: string | null; is_bye?: boolean | null
    court_number?: number | null; court_order?: number | null; club_a_lineup_submitted?: boolean | null
    club_b_lineup_submitted?: boolean | null; qualifier_label_a?: string | null; qualifier_label_b?: string | null }[]
  rubberCounts: Record<string, number>      // tie_id → 만들어진 경기 칸 수
  standings: { group_id: string | null; club_id: string }[]
  // 알림: 구독이 있는 팀(개인전)·클럽(단체전) id
  pushIds: string[]
  // 앱A 신청 명단 (연동 안 된 대회는 null, 읽기 실패면 error)
  appA: null | { error?: string
    entries?: { division: string; names: string[] }[]                    // 개인전: 부서 + 선수 이름들
    clubEntries?: { division: string; club: string; members: number }[]  // 단체전: 부서 + 클럽 + 인원
  }
}

const norm = (s: string | null | undefined) => (s || '').replace(/\s+/g, '')
const uniq = <T,>(a: T[]) => Array.from(new Set(a))
const dayAdd = (d: string, n: number) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10) }
const md = (d?: string | null) => d ? `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}` : ''

const G = { set: '대회 설정', roster: '명단', group: '조 · 예선', finals: '본선', court: '코트', notify: '알림' }
const INDIV_ROUNDS = ['128강', '64강', '32강', '16강', '8강', '4강', '결승']
const TEAM_ROUNDS = ['round_of_32', 'round_of_16', 'quarter', 'semi', 'final']
const TEAM_ROUND_LABEL: Record<string, string> = { full_league: '풀리그', group: '조별리그', round_of_32: '32강', round_of_16: '16강', quarter: '8강', semi: '4강', final: '결승' }

export function runPrecheck(input: PrecheckInput): CheckItem[] {
  // 기권 처리된 팀(048)은 명단·조·알림 점검에서 뺀다. 앱A 신청에 아직 남아 있어도 차이로 보지 않는다.
  const withdrawn = input.teams.filter(t => t.withdrawn_at)
  const d: PrecheckInput = withdrawn.length ? { ...input, teams: input.teams.filter(t => !t.withdrawn_at) } : { ...input }
  if (withdrawn.length && d.appA && d.appA.entries) {
    const dnm = new Map(input.divisions.map(x => [x.id, x.name]))
    const k = (div: string, names: (string | null | undefined)[]) => norm(div) + '|' + names.map(norm).filter(Boolean).sort().join('/')
    const gone = withdrawn.map(t => k((t.division_id && dnm.get(t.division_id)) || '부서 없음', [t.player1_name, t.player2_name]))
    d.appA = { ...d.appA, entries: d.appA.entries.filter(e => { const i = gone.indexOf(k(e.division, e.names)); if (i < 0) return true; gone.splice(i, 1); return false }) }
  }
  // 불참 처리된 클럽(049)도 같다. 단, 이미 대전을 해서 조·대전에 남아 있는 클럽은 그대로 둔다(대전 점검에 필요).
  const wdClubs = input.clubs.filter(c => c.withdrawn_at)
  const usedClub = new Set<string>([...input.ties.flatMap(t => [t.club_a_id, t.club_b_id]), ...input.standings.map(s => s.club_id)].filter((x): x is string => !!x))
  const goneClubs = wdClubs.filter(c => !usedClub.has(c.id))
  if (goneClubs.length) {
    const goneIds = new Set(goneClubs.map(c => c.id))
    d.clubs = input.clubs.filter(c => !goneIds.has(c.id))
    d.clubMembers = input.clubMembers.filter(m => !goneIds.has(m.club_id))
    if (d.appA && d.appA.clubEntries) {
      const dnm = new Map(input.divisions.map(x => [x.id, x.name]))
      const gk = new Set(goneClubs.map(c => norm((c.division_id && dnm.get(c.division_id)) || '부서 없음') + '|' + norm(c.name)))
      d.appA = { ...d.appA, clubEntries: d.appA.clubEntries.filter(e => !gk.has(norm(e.division) + '|' + norm(e.club))) }
    }
  }
  const out: CheckItem[] = []
  const isTeam = d.event.event_type === 'team'
  const add = (group: string, level: CheckLevel, title: string, extra: Partial<CheckItem> = {}) =>
    out.push({ group, level, title, ...extra })
  // 문제 목록이 비면 통과, 있으면 level 로
  const check = (group: string, bad: string[], level: 'fail' | 'warn', okTitle: string, badTitle: (n: number) => string, extra: Partial<CheckItem> = {}) =>
    bad.length ? add(group, level, badTitle(bad.length), { list: bad, ...extra }) : add(group, 'ok', okTitle)

  const divName = new Map(d.divisions.map(x => [x.id, x.name]))
  const dn = (id: string | null | undefined) => (id && divName.get(id)) || '부서 없음'
  const divDate = new Map(d.divisions.map(x => [x.id, x.match_date || d.event.date || '']))
  const dateOf = (id: string | null | undefined) => (id && divDate.get(id)) || d.event.date || ''
  const courtNames = d.venues.flatMap(v => (v.courts && v.courts.length > 0) ? v.courts
    : Array.from({ length: v.court_count || 0 }, (_, i) => `${(v.short_name || v.name || '').trim() || '코트'}-${i + 1}`))

  // ───────── 1. 대회 설정 ─────────
  {
    const evDate = d.event.date || ''
    const early = d.divisions.filter(x => x.match_date && evDate && x.match_date < evDate)
    const far = d.divisions.filter(x => x.match_date && evDate && x.match_date > dayAdd(evDate, 3))
    check(G.set, early.map(x => `${x.name}: 경기일 ${md(x.match_date)} (대회 시작일 ${md(evDate)}보다 앞)`), 'fail',
      '부서 경기일이 대회 날짜와 맞음', n => `부서 경기일이 대회 시작일보다 앞선 부서 ${n}개`,
      { detail: '대회 날짜를 옮긴 뒤 부서 경기일이 예전 날짜로 남아 있을 수 있습니다.', href: '/dashboard/settings', hrefLabel: '설정으로' })
    if (far.length) add(G.set, 'warn', `부서 경기일이 대회 시작일보다 4일 넘게 뒤인 부서 ${far.length}개`,
      { list: far.map(x => `${x.name}: ${md(x.match_date)}`), href: '/dashboard/settings', hrefLabel: '설정으로' })

    const openCount = isTeam
      ? d.ties.filter(t => t.status !== 'completed' && t.status !== 'bye' && !t.is_bye).length
      : d.matches.filter(m => m.status !== 'FINISHED').length
    if (d.event.status === 'completed' && openCount > 0)
      add(G.set, 'fail', `대회 상태가 '종료'인데 안 끝난 경기가 ${openCount}개 있습니다`,
        { detail: '종료 상태에서는 메인·공개 화면에 이 대회가 뜨지 않을 수 있습니다.', href: '/dashboard/settings', hrefLabel: '설정으로' })
    else add(G.set, 'ok', `대회 상태 확인 (${d.event.status === 'completed' ? '종료 · 남은 경기 없음' : '진행 가능'})`)

    if (d.venues.length === 0) add(G.set, 'fail', '경기장이 등록되지 않았습니다', { href: '/dashboard/settings', hrefLabel: '설정으로' })
    else {
      check(G.set, d.venues.filter(v => courtNames.length === 0 || (!(v.courts && v.courts.length) && !v.court_count)).map(v => v.name), 'fail',
        `경기장 ${d.venues.length}곳 · 코트 ${courtNames.length}면`, n => `코트가 없는 경기장 ${n}곳`, { href: '/dashboard/settings', hrefLabel: '설정으로' })
      check(G.set, d.venues.filter(v => !v.hasPin).map(v => v.name), 'warn',
        '모든 경기장에 경기장 PIN 있음', n => `경기장 PIN이 없는 경기장 ${n}곳`,
        { detail: '경기장 담당자가 현장 화면에 들어갈 수 없습니다.', href: '/dashboard/settings', hrefLabel: '설정으로' })
    }
    if (d.hasMasterPin) add(G.set, 'ok', '마스터 PIN 있음')
    else add(G.set, 'warn', '마스터 PIN이 없습니다', { detail: '현장에서 코트 이동·점수 수정을 하려면 필요합니다.', href: '/dashboard/settings', hrefLabel: '설정으로' })
  }

  // PIN 중복 묶기 — 같은 PIN 을 쓰는 서로 다른 대상. sameOwner 면 (한 사람이 두 부서) 주의로만.
  const pinDup = <T,>(rows: T[], pin: (r: T) => string | null | undefined, sameOwner: (a: T, b: T) => boolean, label: (r: T) => string) => {
    const by = new Map<string, T[]>()
    for (const r of rows) { const p = (pin(r) || '').trim(); if (p) by.set(p, [...(by.get(p) || []), r]) }
    const fail: string[] = [], warn: string[] = []
    by.forEach(list => {
      if (list.length < 2) return
      const allSame = list.every((x, i) => i === 0 || sameOwner(list[0], x))
      ;(allSame ? warn : fail).push(list.map(label).join(' ↔ '))
    })
    return { fail, warn }
  }

  if (!isTeam) {
    // ───────── 2. 명단 (개인전) ─────────
    const T = new Map(d.teams.map(t => [t.id, t]))
    const tLabel = (t: PrecheckInput['teams'][number]) => `${dn(t.division_id)} ${[t.player1_name, t.player2_name].filter(Boolean).join('/') || t.team_name || '이름 없음'}`
    const players = (t: PrecheckInput['teams'][number]) =>
      [[t.player1_name, t.p1_club], [t.player2_name, t.p2_club]].filter(p => norm(p[0])).map(p => norm(p[0]) + '|' + norm(p[1]))

    if (withdrawn.length) add(G.roster, 'info', `기권 처리된 팀 ${withdrawn.length} (점검에서 제외)`,
      { list: withdrawn.map(t => `${dn(t.division_id)} ${[t.player1_name, t.player2_name].filter(Boolean).join('/')}`), href: '/dashboard/teams', hrefLabel: '팀 관리로' })
    if (d.teams.length === 0) add(G.roster, 'fail', '등록된 팀이 없습니다', { href: '/dashboard/sync', hrefLabel: '앱A 연동으로' })
    else {
      const dup = pinDup(d.teams, t => t.pin, (a, b) => players(a).some(p => players(b).includes(p)), tLabel)
      // 같은 PIN 인 팀들은 PIN 화면에서 경기가 함께 보이고 점수도 넣을 수 있다 (_same_pin_team_ids)
      // 2026 실자료: 같은 PIN 묶음 25개 중 22개가 성이 같은 형제(부모 폰 하나로 봄) → 형제는 참고로만, 성이 다른 묶음만 경고
      const sur = (t: PrecheckInput['teams'][number]) => norm(t.player1_name).slice(0, 1)
      const stranger = pinDup(d.teams, t => t.pin, (a, b) => players(a).some(p => players(b).includes(p)) || (!!sur(a) && sur(a) === sur(b)), tLabel).fail
      const family = dup.fail.filter(x => !stranger.includes(x))
      check(G.roster, stranger, 'warn', '남남인 팀이 같은 PIN을 쓰지 않음', n => `성이 다른 팀끼리 같은 PIN을 씁니다 (${n}건)`,
        { detail: 'PIN을 넣으면 서로의 경기가 함께 보이고 점수도 넣을 수 있습니다. 가족이 아니면 팀 관리에서 한쪽 PIN을 바꿔 주세요.', href: '/dashboard/teams', hrefLabel: '팀 관리로' })
      if (family.length) add(G.roster, 'info', `형제·가족으로 보이는 팀 ${family.length}묶음은 PIN 하나로 경기를 함께 봅니다`, { detail: '성이 같아 가족으로 봤습니다. 남남이면 한쪽 PIN을 바꿔 주세요.', list: family })
      if (dup.warn.length) add(G.roster, 'info', `두 부서에 나오는 선수 ${dup.warn.length}명은 PIN 하나로 두 팀 경기를 함께 봅니다`, { list: dup.warn })
      check(G.roster, d.teams.filter(t => !(t.pin || '').trim()).map(tLabel), 'fail', '모든 팀에 PIN 있음', n => `PIN이 없는 팀 ${n}`,
        { detail: '선수가 점수를 넣을 수 없습니다.', href: '/dashboard/teams', hrefLabel: '팀 관리로' })
      check(G.roster, d.teams.filter(t => !norm(t.player1_name) || !norm(t.team_name)).map(tLabel), 'fail',
        '모든 팀에 선수 이름 있음', n => `선수 이름이 빈 팀 ${n}`, { href: '/dashboard/teams', hrefLabel: '팀 관리로' })

      // 한 선수(이름+클럽)가 두 팀
      const by = new Map<string, PrecheckInput['teams']>()
      for (const t of d.teams) for (const p of players(t)) by.set(p, [...(by.get(p) || []), t])
      const sameDiv: string[] = [], sameDay: string[] = []
      by.forEach((list, key) => {
        if (list.length < 2) return
        const who = key.split('|')[0] + (key.split('|')[1] ? `(${key.split('|')[1]})` : '')
        const divs = list.map(t => t.division_id)
        if (uniq(divs).length < divs.length) sameDiv.push(`${who}: ${list.map(t => dn(t.division_id)).join(' + ')}`)
        else if (uniq(list.map(t => dateOf(t.division_id))).length < list.length) sameDay.push(`${who}: ${list.map(t => dn(t.division_id)).join(' + ')}`)
      })
      check(G.roster, sameDiv, 'fail', '한 선수가 같은 부서 두 팀에 없음', n => `한 선수가 같은 부서 두 팀에 있습니다 (${n}명)`,
        { detail: '동명이인이면 클럽 이름이 다르게 들어가 있는지 확인하세요.', href: '/dashboard/teams', hrefLabel: '팀 관리로' })
      if (sameDay.length) add(G.roster, 'warn', `같은 날 두 부서에 나오는 선수 ${sameDay.length}명`,
        { detail: '경기가 겹칠 수 있습니다. 동명이인일 수도 있습니다.', list: sameDay, href: '/dashboard/teams', hrefLabel: '팀 관리로' })
    }

    // 앱A 신청 명단과 비교
    if (!d.appA) add(G.roster, 'info', '앱A와 연결되지 않은 대회라 신청 명단 비교는 건너뜁니다')
    else if (d.appA.error) add(G.roster, 'warn', '앱A 신청 명단을 읽지 못했습니다', { detail: d.appA.error })
    else {
      const keyOf = (div: string, names: (string | null | undefined)[]) => norm(div) + '|' + names.map(norm).filter(Boolean).sort().join('/')
      const A = (d.appA.entries || []).map(e => ({ div: e.division, names: e.names.map(norm).filter(Boolean), key: keyOf(e.division, e.names) }))
      const B = d.teams.map(t => ({ div: dn(t.division_id), names: [t.player1_name, t.player2_name].map(norm).filter(Boolean), key: keyOf(dn(t.division_id), [t.player1_name, t.player2_name]) }))
      // 같은 키가 여러 번 있을 수 있으므로(동명이인 단식) 개수로 뺀다
      const count = (rows: { key: string }[]) => { const m = new Map<string, number>(); rows.forEach(r => m.set(r.key, (m.get(r.key) || 0) + 1)); return m }
      const cA = count(A), cB = count(B)
      const takeExtra = <R extends { key: string }>(rows: R[], other: Map<string, number>) => { const used = new Map<string, number>(); return rows.filter(r => { const u = (used.get(r.key) || 0) + 1; used.set(r.key, u); return u > (other.get(r.key) || 0) }) }
      let onlyA = takeExtra(A, cB), onlyB = takeExtra(B, cA)
      // 같은 부서에서 한 명만 같은 팀끼리 짝 → '선수가 다른 팀'
      const changed: string[] = []
      for (const a of [...onlyA]) {
        const b = onlyB.find(x => norm(x.div) === norm(a.div) && x.names.some(n => a.names.includes(n)))
        if (!b) continue
        changed.push(`${a.div}: 앱A ${a.names.join('/')} ↔ 여기 ${b.names.join('/')}`)
        onlyA = onlyA.filter(x => x !== a); onlyB = onlyB.filter(x => x !== b)
      }
      const sync = { href: '/dashboard/sync', hrefLabel: '앱A 연동으로' }
      if (!onlyA.length && !onlyB.length && !changed.length) add(G.roster, 'ok', `앱A 신청 명단과 일치 (${A.length}팀)`)
      else {
        if (changed.length) add(G.roster, 'warn', `앱A와 선수가 다른 팀 ${changed.length}`, { detail: '현장 교체로 일부러 바꾼 것이면 그대로 두면 됩니다.', list: changed, ...sync })
        if (onlyA.length) add(G.roster, 'warn', `앱A에는 신청이 있는데 여기에 없는 팀 ${onlyA.length}`, { detail: '가져오기 이후에 들어온 신청일 수 있습니다.', list: onlyA.map(a => `${a.div} ${a.names.join('/')}`), ...sync })
        if (onlyB.length) add(G.roster, 'warn', `여기에만 있고 앱A 신청에는 없는 팀 ${onlyB.length}`, { detail: '앱A에서 취소됐거나 여기서 직접 등록한 팀입니다.', list: onlyB.map(b => `${b.div} ${b.names.join('/')}`), ...sync })
      }
    }

    // ───────── 3. 조 · 예선 (개인전) ─────────
    const GM = d.matches.filter(m => (m.stage || '').toUpperCase() === 'GROUP')
    const gIds = new Set(d.groups.map(g => g.id))
    const gLabel = (g: PrecheckInput['groups'][number]) => `${dn(g.division_id)} ${g.group_label || (g.group_num ? g.group_num + '조' : '')}`
    const membersOf = new Map<string, string[]>()
    for (const x of d.groupMembers) if (gIds.has(x.group_id)) membersOf.set(x.group_id, [...(membersOf.get(x.group_id) || []), x.team_id])
    const tName = (id?: string | null) => { const t = id ? T.get(id) : null; return t ? [t.player1_name, t.player2_name].filter(Boolean).join('/') : '?' }

    if (d.groups.length === 0) {
      if (d.teams.length) add(G.group, 'warn', '아직 조편성을 하지 않았습니다', { href: '/dashboard/groups', hrefLabel: '조편성으로' })
    } else {
      const orphan = GM.filter(m => !m.group_id || !gIds.has(m.group_id))
      check(G.group, orphan.map(m => `${dn(m.division_id)} ${m.match_num ?? ''} ${tName(m.team_a_id)} vs ${tName(m.team_b_id)}`.replace(/\s+/g, ' ')), 'fail',
        '조가 없는 옛 예선 경기 없음', n => `조가 없는 옛 예선 경기 ${n}개`,
        { detail: '조를 다시 짜면서 남은 경기입니다. 코트판·선수 화면에 잘못 나올 수 있습니다.', href: '/dashboard/groups', hrefLabel: '조편성으로' })

      const inGroups = new Map<string, number>()
      membersOf.forEach(list => list.forEach(id => inGroups.set(id, (inGroups.get(id) || 0) + 1)))
      const divWithGroups = new Set(d.groups.map(g => g.division_id))
      const noGroup = d.teams.filter(t => divWithGroups.has(t.division_id) && !inGroups.get(t.id))
      const twoGroup = d.teams.filter(t => (inGroups.get(t.id) || 0) > 1)
      check(G.group, [...noGroup.map(t => tLabel(t) + ' — 조 없음'), ...twoGroup.map(t => tLabel(t) + ' — 조가 두 개')], 'fail',
        '모든 팀이 한 조에 들어 있음', n => `조에 안 들어갔거나 두 조에 든 팀 ${n}`,
        { detail: '팀 관리의 [조 이동]으로 조에 넣으면 경기도 함께 만들어집니다. 안 나오는 팀이면 [기권]으로 처리하세요.', href: '/dashboard/teams', hrefLabel: '팀 관리로' })
      // 조 없이 바로 토너먼트를 하는 부서가 있으므로, 경기가 하나도 없는 부서만
      const noDiv = d.divisions.filter(x => !divWithGroups.has(x.id) && d.teams.some(t => t.division_id === x.id) && !d.matches.some(m => m.division_id === x.id))
      if (noDiv.length) add(G.group, 'warn', `조편성도 대진도 아직 없는 부서 ${noDiv.length}개`, { list: noDiv.map(x => x.name), href: '/dashboard/groups', hrefLabel: '조편성으로' })

      const bad: string[] = [], split3: string[] = []
      for (const g of d.groups) {
        const mem = membersOf.get(g.id) || []; const ms = GM.filter(m => m.group_id === g.id)
        const need = mem.length * (mem.length - 1) / 2
        const why: string[] = []
        if (mem.length < 2) why.push(`팀 ${mem.length}`)
        if (ms.length !== need) why.push(`경기 ${ms.length}개 (있어야 할 수 ${need})`)
        // 3팀 조는 2·3번째 경기 팀이 아직 비어 있을 수 있다(승자 다음 경기 규칙) → 채워진 자리만 본다
        const stranger = ms.filter(m => (m.team_a_id && !mem.includes(m.team_a_id)) || (m.team_b_id && !mem.includes(m.team_b_id)))
        if (stranger.length) why.push(`조에 없는 팀의 경기 ${stranger.length}개`)
        const pairs = ms.filter(m => m.team_a_id && m.team_b_id).map(m => [m.team_a_id, m.team_b_id].sort().join())
        if (uniq(pairs).length < pairs.length) why.push('같은 대진이 두 번')
        if (mem.some(id => T.get(id) && T.get(id)!.division_id !== g.division_id)) why.push('다른 부서 팀이 들어 있음')
        if (why.length) bad.push(`${gLabel(g)}: ${why.join(', ')}`)
        if (mem.length === 3) { const cs = uniq(ms.filter(m => m.court && m.status !== 'FINISHED').map(m => m.court)); if (cs.length > 1) split3.push(`${gLabel(g)}: ${cs.join(', ')}`) }
      }
      check(G.group, bad, 'fail', `조 구성과 예선 경기가 맞음 (${d.groups.length}개 조)`, n => `조 구성과 예선 경기가 안 맞는 조 ${n}개`,
        { detail: '조를 바꾼 뒤 경기를 다시 만들지 않았을 때 생깁니다.', href: '/dashboard/groups', hrefLabel: '조편성으로' })
      if (split3.length) add(G.group, 'warn', `3팀 조 경기가 여러 코트에 흩어진 조 ${split3.length}개`,
        { detail: '3팀 조는 앞 경기 결과로 다음 경기가 정해져서 한 코트에 모으는 것이 안전합니다.', list: split3, href: '/dashboard/courts', hrefLabel: '코트 배정으로' })
    }

    // ───────── 4. 본선 (개인전) ─────────
    for (const dv of d.divisions) {
      const F = d.matches.filter(m => m.division_id === dv.id && (m.stage || '').toUpperCase() === 'FINALS')
      const gs = d.groups.filter(g => g.division_id === dv.id)
      if (!F.length) {
        if (gs.length && dv.format !== 'full_league') add(G.finals, 'warn', `${dv.name}: 본선 대진이 아직 없습니다`, { href: '/dashboard/tournament', hrefLabel: '본선으로' })
        continue
      }
      const rounds = INDIV_ROUNDS.filter(r => F.some(m => m.round === r)).map(r => F.filter(m => m.round === r).sort((a, b) => (a.slot || 0) - (b.slot || 0)))
      const sizeOk = rounds.length > 0 && rounds.every((r, i) => i === 0 || r.length * 2 === rounds[i - 1].length) && rounds[rounds.length - 1].length === 1
        && rounds.reduce((s, r) => s + r.length, 0) === F.length
      const shape = rounds.map(r => `${r[0].round} ${r.length}`).join(' → ')
      if (!sizeOk) add(G.finals, 'fail', `${dv.name}: 본선 라운드 크기가 이상합니다`, { detail: shape || `경기 ${F.length}개`, href: '/dashboard/tournament', hrefLabel: '본선으로' })

      // 조 순위 자리("3조 1위") — 예선 결과로 채워지면 사라지므로 남아 있을 때만 본다
      const labs = F.flatMap(m => [m.qualifier_label_a, m.qualifier_label_b]).filter((x): x is string => !!x)
      const parsed = labs.map(l => { const m = /^(\d+)조\s*(\d+)위$/.exec(l.trim()); return m ? { g: Number(m[1]), r: Number(m[2]), l } : null }).filter((x): x is { g: number; r: number; l: string } => !!x)
      const problems: string[] = []
      const dupl = uniq(labs.filter((l, i) => labs.indexOf(l) !== i))
      if (dupl.length) problems.push(`두 번 나온 자리: ${dupl.join(', ')}`)
      const nums = gs.map(g => g.group_num).filter((n): n is number => typeof n === 'number')
      const stray = uniq(parsed.filter(p => !nums.includes(p.g)).map(p => p.l))
      if (stray.length) problems.push(`없는 조의 자리: ${stray.join(', ')}`)
      const allFilled = F.every(m => m.status === 'FINISHED' || (m.team_a_id && m.team_b_id))
      if (parsed.length && !allFilled && rounds.length && !rounds[0].some(m => m.team_a_id || m.team_b_id)) {
        // 아직 아무도 안 올라간 대진: 순위별로 모든 조가 있어야 한다
        for (const r of uniq(parsed.map(p => p.r)).sort()) {
          const have = parsed.filter(p => p.r === r).map(p => p.g)
          const miss = nums.filter(n => !have.includes(n))
          if (miss.length && have.length >= nums.length / 2) problems.push(`${r}위 자리가 없는 조: ${miss.map(n => n + '조').join(', ')}`)
        }
      }
      if (problems.length) add(G.finals, 'fail', `${dv.name}: 조 순위 자리가 빠졌거나 겹칩니다`, { list: problems, href: '/dashboard/tournament', hrefLabel: '본선으로' })

      // 같은 조 1·2위가 결승 전에 만나는지 (첫 라운드 자리 기준)
      let early: string | null = null
      if (sizeOk && rounds.length > 1) {
        const pos = new Map<string, number>()
        rounds[0].forEach((m, i) => [m.qualifier_label_a, m.qualifier_label_b].forEach(l => { if (l) pos.set(l.trim().replace(/\s+/g, ''), i) }))
        let worst = rounds.length
        for (const n of nums) {
          let x = pos.get(`${n}조1위`), y = pos.get(`${n}조2위`)
          if (x === undefined || y === undefined) continue
          let r = 0; while (x !== y) { x >>= 1; y >>= 1; r++ }
          if (r < rounds.length - 1 && r < worst) { worst = r; early = `${n}조 1위와 2위가 ${rounds[r] ? rounds[r][0].round : '첫 경기'}에서 다시 만납니다` }
        }
      }
      if (early) add(G.finals, 'warn', `${dv.name}: 같은 조 1·2위가 결승 전에 만납니다`, { detail: early, href: '/dashboard/tournament', hrefLabel: '본선으로' })
      if (sizeOk && !problems.length && !early) add(G.finals, 'ok', `${dv.name}: 본선 대진 정상 (${shape})`)
    }

    // ───────── 5. 코트 (개인전) ─────────
    {
      const isByeSlot = (m: PrecheckInput['matches'][number]) => (m.stage || '').toUpperCase() !== 'GROUP'
        && (!!(m.team_a_id || m.qualifier_label_a) !== !!(m.team_b_id || m.qualifier_label_b)) && !!(m.qualifier_label_a || m.qualifier_label_b)
      const open = d.matches.filter(m => m.status !== 'FINISHED')
      const courts = { href: '/dashboard/courts', hrefLabel: '코트 배정으로' }
      if (courtNames.length) check(G.court, uniq(d.matches.filter(m => m.court && !courtNames.includes(m.court)).map(m => m.court as string)), 'fail',
        '경기에 적힌 코트 이름이 모두 경기장에 있음', n => `경기장에 없는 코트 이름 ${n}개`,
        { detail: '코트 이름을 바꾼 뒤 예전 이름이 경기에 남아 있습니다. 코트판에 안 나옵니다.', ...courts })
      const seen = new Map<string, string[]>()
      for (const m of open) if (m.court && m.court_order != null) { const k = `${dateOf(m.division_id)}|${m.court}|${m.court_order}`; seen.set(k, [...(seen.get(k) || []), `${dn(m.division_id)} ${m.match_num ?? ''}`.trim()]) }
      const dupo: string[] = []; seen.forEach((v, k) => { if (v.length > 1) dupo.push(`${k.split('|')[1]} ${k.split('|')[2]}번째: ${v.join(' · ')}`) })
      check(G.court, dupo, 'fail', '같은 코트 같은 순서에 겹친 경기 없음', n => `같은 코트 같은 순서에 겹친 경기 ${n}곳`, courts)

      const need = open.filter(m => !isByeSlot(m))
      const none = need.filter(m => !m.court)
      if (!need.length) add(G.court, 'info', '남은 경기가 없습니다')
      else if (!none.length) add(G.court, 'ok', `남은 경기 ${need.length}개 모두 코트 있음`)
      else {
        const by = new Map<string, number>()
        none.forEach(m => { const k = `${dn(m.division_id)} ${(m.stage || '').toUpperCase() === 'GROUP' ? '예선' : (m.round || '본선')}`; by.set(k, (by.get(k) || 0) + 1) })
        add(G.court, 'warn', none.length === need.length ? `코트 배정을 아직 하지 않았습니다 (${need.length}경기)` : `코트가 없는 경기 ${none.length}개 (남은 경기 ${need.length}개 중)`,
          { detail: '본선을 당일 현장에서 배정할 계획이면 그대로 둬도 됩니다.', list: Array.from(by, ([k, n]) => `${k}: ${n}경기`), ...courts })
      }

      // 한 선수가 같은 순서에 두 코트 / 같은 코트에서 연달아 (4팀 이상 조만)
      const slots = new Map<string, { court: string; order: number; date: string; g: string | null | undefined; num: string }[]>()
      for (const m of open) {
        if (!m.court || m.court_order == null) continue
        for (const id of [m.team_a_id, m.team_b_id]) { const t = id ? T.get(id) : null; if (!t) continue
          for (const p of players(t)) slots.set(p, [...(slots.get(p) || []), { court: m.court, order: m.court_order, date: dateOf(m.division_id), g: m.group_id, num: String(m.match_num ?? '') }]) }
      }
      const clash: string[] = [], back: string[] = []
      slots.forEach((list, key) => {
        const who = key.split('|')[0]
        for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
          const a = list[i], b = list[j]; if (a.date !== b.date || a.num === b.num) continue
          if (a.court !== b.court && a.order === b.order) clash.push(`${who}: ${a.court}와 ${b.court} 모두 ${a.order}번째`)
          else if (a.court === b.court && Math.abs(a.order - b.order) === 1 && a.g && a.g === b.g && (membersOf.get(a.g) || []).length >= 4) back.push(`${who}: ${a.court} ${Math.min(a.order, b.order)}·${Math.max(a.order, b.order)}번째`)
        }
      })
      if (clash.length) add(G.court, 'warn', `같은 순서에 두 코트에 잡힌 선수 ${uniq(clash).length}명`, { detail: '두 경기가 동시에 불릴 수 있습니다.', list: uniq(clash), ...courts })
      if (back.length) add(G.court, 'warn', `같은 코트에서 연달아 뛰는 선수 ${uniq(back).length}명 (4팀 이상 조)`, { detail: '쉬는 시간 없이 이어집니다. 순서를 바꿀 수 있으면 바꿔 주세요.', list: uniq(back), ...courts })
      if (need.length && !clash.length && !back.length && none.length < need.length) add(G.court, 'ok', '한 선수가 겹치거나 연달아 뛰는 경기 없음')
    }
  } else {
    // ───────── 2. 명단 (단체전) ─────────
    const C = new Map(d.clubs.map(c => [c.id, c]))
    const cLabel = (c: PrecheckInput['clubs'][number]) => `${dn(c.division_id)} ${c.name}`
    const cn = (id?: string | null) => (id && C.get(id)?.name) || '미정'
    const clubsHref = { href: '/dashboard/teams/clubs', hrefLabel: '클럽 관리로' }
    const memCount = new Map<string, number>()
    d.clubMembers.forEach(m => memCount.set(m.club_id, (memCount.get(m.club_id) || 0) + 1))

    if (wdClubs.length) add(G.roster, 'info', `불참 처리된 클럽 ${wdClubs.length}${goneClubs.length ? ' (대전 전 불참은 점검에서 제외)' : ''}`,
      { list: wdClubs.map(c => cLabel(c) + (usedClub.has(c.id) ? ' — 대전 기록 있음' : '')), ...clubsHref })
    if (d.clubs.length === 0) add(G.roster, 'fail', '등록된 클럽이 없습니다', { href: '/dashboard/sync', hrefLabel: '앱A 연동으로' })
    else {
      const dup = pinDup(d.clubs, c => c.pin, (a, b) => !!norm(a.captain_name) && norm(a.captain_name) === norm(b.captain_name), cLabel)
      check(G.roster, dup.fail, 'fail', '주장이 다른 클럽끼리 같은 PIN을 쓰지 않음', n => `주장이 다른 클럽이 같은 PIN을 씁니다 (${n}건)`,
        { detail: '한 주장이 PIN을 넣으면 다른 클럽 오더가 열릴 수 있습니다.', ...clubsHref })
      if (dup.warn.length) add(G.roster, 'info', `한 주장이 두 팀을 맡아 PIN이 같습니다 (${dup.warn.length}건)`, { detail: 'PIN을 넣은 뒤 팀을 고르는 화면이 나옵니다.', list: dup.warn })
      check(G.roster, d.clubs.filter(c => !(c.pin || '').trim()).map(cLabel), 'fail', '모든 클럽에 주장 PIN 있음', n => `주장 PIN이 없는 클럽 ${n}`,
        { detail: '주장이 오더를 낼 수 없습니다.', ...clubsHref })

      // 한 선수가 두 클럽
      const by = new Map<string, string[]>()
      for (const m of d.clubMembers) { const k = m.app_a_member_id ? 'id:' + m.app_a_member_id : 'n:' + norm(m.name); if (!C.has(m.club_id)) continue; by.set(k, [...(by.get(k) || []), m.club_id + '|' + m.name]) }
      const sameDiv: string[] = [], other: string[] = []
      by.forEach((list, k) => {
        const ids = uniq(list.map(x => x.split('|')[0])); const name = list[0].split('|')[1]
        const txt = `${name}: ${ids.map(id => cLabel(C.get(id)!)).join(' + ')}`
        if (ids.length < list.length && k.startsWith('id:')) sameDiv.push(`${name}: ${cLabel(C.get(ids[0])!)} 명단에 두 번`)
        if (ids.length < 2) return
        if (uniq(ids.map(id => C.get(id)!.division_id)).length < ids.length) sameDiv.push(txt)
        else if (k.startsWith('id:')) other.push(txt)
      })
      check(G.roster, sameDiv, 'fail', '한 선수가 같은 부서 두 클럽(또는 명단에 두 번)에 없음', n => `같은 부서 두 클럽에 있거나 명단에 두 번 있는 선수 ${n}명`,
        { detail: '이름만 같은 동명이인일 수도 있습니다.', ...clubsHref })
      if (other.length) add(G.roster, 'warn', `두 부서 클럽에 모두 들어 있는 선수 ${other.length}명`, { list: other, ...clubsHref })

      // 인원 — 복식 수 × 2 (선수 중복 출전 허용이면 건너뜀)
      const rubbers = d.event.team_rubber_count || 3
      const short: string[] = [], shortBlocked: string[] = []
      if (!d.event.allow_player_reuse) for (const c of d.clubs) {
        const n = memCount.get(c.id) || 0; if (n >= rubbers * 2) continue
        const dv = d.divisions.find(x => x.id === c.division_id)
        ;(dv && dv.allow_empty_order ? short : shortBlocked).push(`${cLabel(c)}: ${n}명 (복식 ${rubbers}개에 ${rubbers * 2}명 필요)`)
      }
      if (shortBlocked.length) add(G.roster, 'fail', `인원이 모자란데 공오더가 꺼진 부서의 클럽 ${shortBlocked.length}`,
        { detail: '오더를 다 채울 수 없습니다. 부서의 공오더 허용을 켜거나 명단을 채워 주세요.', list: shortBlocked, href: '/dashboard/settings', hrefLabel: '설정으로' })
      if (short.length) add(G.roster, 'warn', `인원이 모자라 공오더가 필요한 클럽 ${short.length}`, { list: short, ...clubsHref })
      if (!short.length && !shortBlocked.length) add(G.roster, 'ok', `모든 클럽 인원 충분 (${d.clubs.length}클럽)`)
    }

    if (!d.appA) add(G.roster, 'info', '앱A와 연결되지 않은 대회라 신청 명단 비교는 건너뜁니다')
    else if (d.appA.error) add(G.roster, 'warn', '앱A 신청 명단을 읽지 못했습니다', { detail: d.appA.error })
    else {
      const A = d.appA.clubEntries || []
      const key = (div: string, club: string) => norm(div) + '|' + norm(club)
      const bKeys = new Set(d.clubs.map(c => key(dn(c.division_id), c.name))), aKeys = new Set(A.map(e => key(e.division, e.club)))
      const onlyA = A.filter(e => !bKeys.has(key(e.division, e.club))).map(e => `${e.division} ${e.club}`)
      const onlyB = d.clubs.filter(c => !aKeys.has(key(dn(c.division_id), c.name))).map(cLabel)
      const diff = A.map(e => { const c = d.clubs.find(x => key(dn(x.division_id), x.name) === key(e.division, e.club)); const n = c ? (memCount.get(c.id) || 0) : -1
        return c && n !== e.members ? `${e.division} ${e.club}: 앱A ${e.members}명 ↔ 여기 ${n}명` : '' }).filter(Boolean)
      const sync = { href: '/dashboard/sync', hrefLabel: '앱A 연동으로' }
      if (!onlyA.length && !onlyB.length && !diff.length) add(G.roster, 'ok', `앱A 신청 명단과 일치 (${A.length}클럽)`)
      else {
        if (onlyA.length) add(G.roster, 'warn', `앱A에는 신청이 있는데 여기에 없는 클럽 ${onlyA.length}`, { list: onlyA, ...sync })
        if (onlyB.length) add(G.roster, 'warn', `여기에만 있고 앱A 신청에는 없는 클럽 ${onlyB.length}`, { detail: '앱A에서 취소됐거나 이름을 바꾼 클럽입니다.', list: onlyB, ...sync })
        if (diff.length) add(G.roster, 'warn', `앱A와 선수 수가 다른 클럽 ${diff.length}`, { detail: '현장에서 명단을 고쳤으면 그대로 두면 됩니다.', list: diff, ...sync })
      }
    }

    // ───────── 3. 조 · 예선 (단체전) ─────────
    const gLabel = (id?: string | null) => { const g = d.groups.find(x => x.id === id); return g ? `${dn(g.division_id)} ${g.group_label || ''}`.trim() : '조 없음' }
    const groupTies = d.ties.filter(t => t.round === 'group' || t.round === 'full_league')
    const groupsHref = { href: '/dashboard/teams/groups', hrefLabel: '조편성으로' }
    if (d.clubs.length && !groupTies.length) add(G.group, 'warn', '아직 조편성·예선 대전을 만들지 않았습니다', groupsHref)
    else if (groupTies.length) {
      const gIds = new Set(d.groups.map(g => g.id))
      check(G.group, groupTies.filter(t => t.round === 'group' && (!t.group_id || !gIds.has(t.group_id))).map(t => `${dn(t.division_id)} ${cn(t.club_a_id)} vs ${cn(t.club_b_id)}`), 'fail',
        '조가 없는 옛 예선 대전 없음', n => `조가 없는 옛 예선 대전 ${n}개`, { detail: '조를 다시 짜면서 남은 대전입니다.', ...groupsHref })
      const bad: string[] = []
      for (const g of d.groups) {
        const ts = groupTies.filter(t => t.group_id === g.id); if (!ts.length) continue
        const inTies = uniq(ts.flatMap(t => [t.club_a_id, t.club_b_id]).filter((x): x is string => !!x))
        const inStand = uniq(d.standings.filter(s => s.group_id === g.id).map(s => s.club_id))
        const why: string[] = []
        const a = inTies.filter(id => !inStand.includes(id)), b = inStand.filter(id => !inTies.includes(id))
        if (a.length) why.push(`순위표에 없는 클럽: ${a.map(cn).join(', ')}`)
        if (b.length) why.push(`대전이 없는 클럽: ${b.map(cn).join(', ')}`)
        const n = Math.max(inTies.length, inStand.length), need = n * (n - 1) / 2
        // 3팀 조는 2·3번째 대전의 한쪽이 비어 있을 수 있다 → 대전 수만 본다
        if (ts.length !== need) why.push(`대전 ${ts.length}개 (있어야 할 수 ${need})`)
        if (inTies.some(id => C.get(id) && C.get(id)!.division_id !== g.division_id)) why.push('다른 부서 클럽이 들어 있음')
        if (why.length) bad.push(`${gLabel(g.id)}: ${why.join(' / ')}`)
      }
      check(G.group, bad, 'fail', '조 순위표와 예선 대전이 맞음', n => `순위표와 예선 대전이 안 맞는 조 ${n}개`, { detail: '조를 바꾼 뒤 대전을 다시 만들지 않았을 때 생깁니다.', ...groupsHref })
      const placed = new Set(groupTies.flatMap(t => [t.club_a_id, t.club_b_id]).concat(d.standings.map(s => s.club_id)))
      check(G.group, d.clubs.filter(c => !placed.has(c.id) && groupTies.some(t => t.division_id === c.division_id)).map(cLabel), 'fail',
        '모든 클럽이 조에 들어 있음', n => `조에 안 들어간 클럽 ${n}`, groupsHref)
    }

    // 경기 칸(복식) 수 — 만들어진 대전만
    {
      const bad = d.ties.filter(t => d.rubberCounts[t.id] !== undefined && t.rubber_count && d.rubberCounts[t.id] !== t.rubber_count)
        .map(t => `${dn(t.division_id)} ${TEAM_ROUND_LABEL[t.round || ''] || t.round} ${cn(t.club_a_id)} vs ${cn(t.club_b_id)}: 칸 ${d.rubberCounts[t.id]}개 (정해진 수 ${t.rubber_count})`)
      check(G.group, bad, 'fail', '대전마다 복식 칸 수가 맞음', n => `복식 칸 수가 안 맞는 대전 ${n}개`, { href: '/dashboard/teams/ties', hrefLabel: '대전 관리로' })
    }

    // ───────── 4. 본선 (단체전) ─────────
    for (const dv of d.divisions) {
      const F = d.ties.filter(t => t.division_id === dv.id && TEAM_ROUNDS.includes(t.round || ''))
      const gs = d.groups.filter(g => g.division_id === dv.id)
      const bracketHref = { href: '/dashboard/teams/bracket', hrefLabel: '토너먼트로' }
      if (!F.length) { if (gs.length && dv.format !== 'full_league' && d.ties.some(t => t.division_id === dv.id && t.round === 'group')) add(G.finals, 'warn', `${dv.name}: 본선 대진이 아직 없습니다`, bracketHref); continue }
      const rounds = TEAM_ROUNDS.filter(r => F.some(t => t.round === r)).map(r => F.filter(t => t.round === r).sort((a, b) => (a.bracket_position || 0) - (b.bracket_position || 0)))
      const sizeOk = rounds.every((r, i) => i === 0 || r.length * 2 === rounds[i - 1].length) && rounds[rounds.length - 1].length === 1
      const shape = rounds.map(r => `${TEAM_ROUND_LABEL[r[0].round || '']} ${r.length}`).join(' → ')
      if (!sizeOk) add(G.finals, 'fail', `${dv.name}: 본선 라운드 크기가 이상합니다`, { detail: shape, ...bracketHref })
      const labs = F.flatMap(t => [t.qualifier_label_a, t.qualifier_label_b]).filter((x): x is string => !!x).map(l => l.trim())
      const problems: string[] = []
      const dupl = uniq(labs.filter((l, i) => labs.indexOf(l) !== i)); if (dupl.length) problems.push(`두 번 나온 자리: ${dupl.join(', ')}`)
      const gl = gs.map(g => (g.group_label || '').replace(/\s+/g, ''))
      const stray = uniq(labs.filter(l => { const m = /^(.+조)\s*\d+위$/.exec(l); return m && !gl.includes(m[1].replace(/\s+/g, '')) })); if (stray.length) problems.push(`없는 조의 자리: ${stray.join(', ')}`)
      if (problems.length) add(G.finals, 'fail', `${dv.name}: 조 순위 자리가 겹치거나 없는 조를 가리킵니다`, { list: problems, ...bracketHref })
      let early: string | null = null
      if (sizeOk && rounds.length > 1) {
        const pos = new Map<string, number>()
        rounds[0].forEach((t, i) => [t.qualifier_label_a, t.qualifier_label_b].forEach(l => { if (l) pos.set(l.replace(/\s+/g, ''), i) }))
        for (const g of gl) { let x = pos.get(`${g}1위`), y = pos.get(`${g}2위`); if (x === undefined || y === undefined) continue
          let r = 0; while (x !== y) { x >>= 1; y >>= 1; r++ }
          if (r < rounds.length - 1 && !early) early = `${g} 1위와 2위가 ${TEAM_ROUND_LABEL[rounds[r][0].round || '']}에서 다시 만납니다` }
      }
      if (early) add(G.finals, 'warn', `${dv.name}: 같은 조 1·2위가 결승 전에 만납니다`, { detail: early, ...bracketHref })
      if (sizeOk && !problems.length && !early) add(G.finals, 'ok', `${dv.name}: 본선 대진 정상 (${shape})`)
    }

    // ───────── 5. 코트 (단체전) ─────────
    {
      const courts = { href: '/dashboard/courts', hrefLabel: '코트 배정으로' }
      const open = d.ties.filter(t => t.status !== 'completed' && t.status !== 'bye' && !t.is_bye)
      const isByeSlot = (t: PrecheckInput['ties'][number]) => TEAM_ROUNDS.includes(t.round || '')
        && (!!(t.club_a_id || t.qualifier_label_a) !== !!(t.club_b_id || t.qualifier_label_b)) && !!(t.qualifier_label_a || t.qualifier_label_b)
      const tl = (t: PrecheckInput['ties'][number]) => `${dn(t.division_id)} ${TEAM_ROUND_LABEL[t.round || ''] || t.round} ${cn(t.club_a_id)} vs ${cn(t.club_b_id)}`
      if (courtNames.length) check(G.court, open.filter(t => t.court_number != null && (t.court_number < 1 || t.court_number > courtNames.length)).map(t => `${tl(t)}: ${t.court_number}번 코트`), 'fail',
        '대전에 적힌 코트 번호가 모두 경기장 코트 안에 있음', n => `경기장 코트 수를 벗어난 코트 번호 ${n}개`, courts)
      const seen = new Map<string, string[]>()
      for (const t of open) if (t.court_number != null && t.court_order != null) { const k = `${dateOf(t.division_id)}|${t.court_number}|${t.court_order}`; seen.set(k, [...(seen.get(k) || []), tl(t)]) }
      const dupo: string[] = []; seen.forEach((v, k) => { if (v.length > 1) { const n = Number(k.split('|')[1]); dupo.push(`${courtNames[n - 1] || n + '번 코트'} ${k.split('|')[2]}번째 (${md(k.split('|')[0])}): ${v.join(' · ')}`) } })
      check(G.court, dupo, 'fail', '같은 코트 같은 순서에 겹친 대전 없음', n => `같은 코트 같은 순서에 겹친 대전 ${n}곳`, courts)
      const need = open.filter(t => !isByeSlot(t)), none = need.filter(t => t.court_number == null)
      if (!need.length) add(G.court, 'info', '남은 대전이 없습니다')
      else if (!none.length) add(G.court, 'ok', `남은 대전 ${need.length}개 모두 코트 있음`)
      else {
        const by = new Map<string, number>(); none.forEach(t => { const k = `${dn(t.division_id)} ${TEAM_ROUND_LABEL[t.round || ''] || t.round}`; by.set(k, (by.get(k) || 0) + 1) })
        add(G.court, 'warn', none.length === need.length ? `코트 배정을 아직 하지 않았습니다 (${need.length}대전)` : `코트가 없는 대전 ${none.length}개 (남은 대전 ${need.length}개 중)`,
          { detail: '본선을 당일 현장에서 배정할 계획이면 그대로 둬도 됩니다.', list: Array.from(by, ([k, n]) => `${k}: ${n}대전`), ...courts })
      }
      // 한 클럽이 같은 순서에 두 코트
      const slots = new Map<string, { c: number; o: number; date: string }[]>()
      for (const t of open) if (t.court_number != null && t.court_order != null) for (const id of [t.club_a_id, t.club_b_id]) if (id) slots.set(id, [...(slots.get(id) || []), { c: t.court_number, o: t.court_order, date: dateOf(t.division_id) }])
      const clash: string[] = []
      slots.forEach((list, id) => { for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) { const a = list[i], b = list[j]
        if (a.date === b.date && a.c !== b.c && a.o === b.o) clash.push(`${cn(id)}: ${courtNames[a.c - 1] || a.c}와 ${courtNames[b.c - 1] || b.c} 모두 ${a.o}번째`) } })
      if (clash.length) add(G.court, 'warn', `같은 순서에 두 코트에 잡힌 클럽 ${uniq(clash).length}`, { detail: '두 대전이 동시에 불릴 수 있습니다.', list: uniq(clash), ...courts })

      const noLineup = need.filter(t => t.club_a_id && t.club_b_id).flatMap(t => [!t.club_a_lineup_submitted ? cn(t.club_a_id) : '', !t.club_b_lineup_submitted ? cn(t.club_b_id) : ''].filter(Boolean))
      if (noLineup.length) add(G.court, 'info', `아직 오더를 안 낸 대전 자리 ${noLineup.length}`, { detail: '대회 전에는 정상입니다. 당일 현황판에서도 볼 수 있습니다.', list: uniq(noLineup) })
    }
  }

  // ───────── 6. 알림 ─────────
  {
    const rows = isTeam ? d.clubs.map(c => ({ id: c.id, label: `${dn(c.division_id)} ${c.name}` }))
      : d.teams.map(t => ({ id: t.id, label: `${dn(t.division_id)} ${[t.player1_name, t.player2_name].filter(Boolean).join('/')}` }))
    const on = new Set(d.pushIds); const off = rows.filter(r => !on.has(r.id))
    const unit = isTeam ? '클럽' : '팀'
    if (rows.length) add(G.notify, off.length * 2 > rows.length ? 'warn' : 'ok', `알림을 켠 ${unit} ${rows.length - off.length} / ${rows.length}`,
      off.length ? { detail: '안 켠 팀은 코트 호출 알림을 못 받습니다. 공지에 알림 켜는 방법을 한 번 더 안내해 주세요.', list: off.map(r => r.label) } : {})
    // ⚡ 와 코트 배정 상태가 맞는지: 예선만 깔았으면 ⚡ 를 켜야 본선이 자동으로 들어간다
    const openM = d.matches.filter(m => m.status !== 'FINISHED'), openT = d.ties.filter(t => t.status !== 'completed' && !t.is_bye)
    const isGrpT = (t: PrecheckInput['ties'][number]) => t.round === 'group' || t.round === 'full_league'
    const grpAll = openM.filter(m => m.stage === 'GROUP').length + openT.filter(isGrpT).length
    const grpNoCourt = openM.filter(m => m.stage === 'GROUP' && !m.court).length + openT.filter(t => isGrpT(t) && t.court_number == null).length
    const finAll = openM.filter(m => m.stage !== 'GROUP').length + openT.filter(t => !isGrpT(t)).length
    const finNoCourt = openM.filter(m => m.stage !== 'GROUP' && !m.court).length + openT.filter(t => !isGrpT(t) && t.court_number == null).length
    const courtsHref = { href: '/dashboard/courts', hrefLabel: '코트 배정으로' }
    if (!d.event.auto_fill_courts && grpAll > 0 && grpNoCourt === 0 && finNoCourt > 0)
      add(G.notify, 'warn', `본선 ${finNoCourt}경기에 코트가 없고 ⚡ 자동 배정도 꺼져 있습니다`,
        { detail: '⚡를 켜면 본선은 비는 코트에 자동으로 들어갑니다. 끈 채로 두려면 본선 코트를 직접 배정해야 합니다.', ...courtsHref })
    else if (d.event.auto_fill_courts && finAll > 0 && finNoCourt === 0)
      add(G.notify, 'info', '⚡ 자동 배정이 켜져 있지만 본선까지 모두 직접 배정돼 있어 ⚡가 할 일이 없습니다', courtsHref)
    else add(G.notify, 'info', d.event.auto_fill_courts ? '⚡ 빈 코트 자동 배정이 켜져 있습니다' : '⚡ 빈 코트 자동 배정이 꺼져 있습니다 (코트는 직접 배정)', courtsHref)
  }
  return out
}

export function summarize(items: CheckItem[]) {
  return { fail: items.filter(i => i.level === 'fail').length, warn: items.filter(i => i.level === 'warn').length, ok: items.filter(i => i.level === 'ok').length }
}
