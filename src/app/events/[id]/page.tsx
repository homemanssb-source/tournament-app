// ============================================================
// src/app/events/[id]/page.tsx
// ✅ TeamBracketView: 가로 브래킷 형태로 교체 (운영자와 동일)
// ✅ preparing 상태 대회 잠금 처리
// ✅ ResultsView: 조별 순위 + 경기결과 목록 추가
// ✅ [FIX] LIVE 배너 + TeamMatchesView 코트명: court_number 숫자 → venues short_name-N 변환
// ============================================================
'use client'
import React from 'react'
import { ifVisible } from '@/lib/polling'
import { useEffect, useState, useCallback } from 'react'
import { tieGroupPlaceholders } from '@/lib/tournament'
import { useParams, useSearchParams } from 'next/navigation'
import Link from 'next/link'
import { supabase, Division, Match } from '@/lib/supabase'
import TournamentBracket from '@/components/TournamentBracket'
import CourtBoard from '@/components/CourtBoard'
import { PlayerDetailProvider, PlayerName } from '@/components/PlayerDetailSheet'
import { parseScorePair, isWalkoverScore } from '@/lib/score'
import { fetchClubs, fetchTies, fetchStandings, fetchEventTeamConfig } from '@/lib/team-api'
import { getFormatLabel, getRoundLabel, getTieStatusLabel, getTieStatusColor, getMajority } from '@/lib/team-utils'
import type { Club, TieWithClubs, StandingWithClub, EventTeamConfig } from '@/types/team'
import { NameSearchContext, useNameSearch, normSearch, hitSearch } from '@/lib/name-search'
import Icon from '@/components/Icon'
import { useBigText } from '@/lib/big-text'
import { computeLeagueStandings, leagueAllFinished, leaguePlacement, divisionTeamFormat, type LeagueRow } from '@/lib/league'

type Mode = 'individual' | 'team'
type IndividualTab = 'groups' | 'tournament' | 'results' | 'courts'
type TeamTab = 'standings' | 'matches' | 'bracket' | 'courts'

// 부서 선택 버튼
const DIV_CHIP = 'shrink-0 min-h-[40px] px-4 rounded-full border-[1.5px] text-[15px] font-bold whitespace-nowrap'
const DIV_CHIP_ON = 'bg-ink border-ink text-white'
const DIV_CHIP_OFF = 'bg-white border-line text-sub'
// 카드 · 순위표 공통
const CARD = 'bg-white rounded-[20px] overflow-hidden'
const TH = 'px-2 py-1.5 text-[13px] font-bold text-sub'
const RANK = 'inline-flex w-[26px] h-[26px] rounded-full items-center justify-center text-[13.5px] font-extrabold'
const TAG = 'text-[12.5px] font-extrabold px-[9px] py-[3px] rounded-full whitespace-nowrap'
const diffClass = (d: number) => d > 0 ? 'text-accent font-bold' : d < 0 ? 'text-live' : 'text-faint'

// ✅ [FIX] court_number → short_name-N 변환 (components/CourtBoard.tsx 와 동일 로직)
interface Venue { id: string; name: string; short_name: string; court_count: number }
function courtNumToName(courtNumber: number | null | undefined, venues: Venue[]): string {
  if (!courtNumber) return ''
  if (venues.length === 0) return `코트-${courtNumber}`
  if (venues.length === 1) return `${venues[0].short_name || venues[0].name}-${courtNumber}`
  let offset = 0
  for (const v of venues) {
    const count = v.court_count || 0
    if (courtNumber <= offset + count) return `${v.short_name || v.name}-${courtNumber - offset}`
    offset += count
  }
  const last = venues[venues.length - 1]
  return `${last.short_name || last.name}-${courtNumber}`
}

// ─── 공통 헬퍼: "전태홍(제주하나)/강기호(행복배틀)" → [{ name, club }] ───
function parsePlayers(raw: string): { name: string; club: string }[] {
  if (!raw || raw === 'TBD' || raw === 'BYE') return []
  return raw.split('/').map(p => {
    const m = p.trim().match(/^(.+?)\((.+)\)$/)
    return m ? { name: m[1].trim(), club: m[2].trim() } : { name: p.trim(), club: '' }
  })
}

// 클럽명 최대 6자 축약
function shortClub(club: string, max = 6): string {
  return club.length > max ? club.slice(0, max) + '…' : club
}

// 선수 쌍: 이름 굵게, 클럽명 최대 6자 축약
function PlayerPair({ raw, winner, trophy, align = 'left' }: { raw: string; winner?: boolean; trophy?: boolean; align?: 'left' | 'right' }) {
  const players = parsePlayers(raw)
  if (players.length === 0) {
    return <span className={`font-bold text-[15px] ${winner ? 'text-accent' : 'text-sub'}`}>{raw || 'TBD'}</span>
  }
  return (
    <div className={`flex items-start gap-1.5 min-w-0 ${align === 'right' ? 'flex-row-reverse' : 'flex-row'}`}>
      {trophy && <Icon name="trophy" size={15} className="text-accent self-start mt-0.5" />}
      {players.map((p, i) => (
        <React.Fragment key={i}>
          {i > 0 && <span className={`font-normal flex-shrink-0 text-[15px] leading-tight ${winner ? 'text-accent' : 'text-faint'}`}>/</span>}
          <div className={`min-w-0 ${align === 'right' ? 'text-right' : ''}`}>
            <PlayerName name={p.name} club={p.club}
              className={`block text-[15px] font-bold leading-tight truncate ${winner ? 'text-accent' : 'text-body'}`} />
            {p.club && (
              <div className={`text-xs text-sub leading-tight truncate mt-px ${align === 'right' ? 'text-right' : ''}`} title={p.club}>
                {shortClub(p.club)}
              </div>
            )}
          </div>
        </React.Fragment>
      ))}
    </div>
  )
}

async function logAccess(eventId: string, page: string, tab?: string) {
  try {
    const device = window.innerWidth < 768 ? 'mobile' : 'desktop'
    await supabase.from('access_logs').insert({ event_id: eventId, page, tab: tab || null, device })
  } catch {}
}

export default function EventDetailPage() {
  const { id } = useParams()
  const searchParams = useSearchParams()
  const dateFilter = searchParams.get('date') // 대회목록에서 넘어온 날짜 (예: "2025-05-10")
  const eventId = id as string
  const [event, setEvent] = useState<any>(null)
  const [loading, setLoading] = useState(true)
  const [mode, setMode] = useState<Mode>('individual')

  const [divisions, setDivisions] = useState<Division[]>([])
  const [activeDivision, setActiveDivision] = useState('')
  // ?tab=courts — 첫 화면의 '코트 현황' 버튼으로 들어오면 코트현황 탭부터
  const startOnCourts = searchParams.get('tab') === 'courts'
  const [iTab, setITab] = useState<IndividualTab>(startOnCourts ? 'courts' : 'groups')

  const [tTab, setTTab] = useState<TeamTab>(startOnCourts ? 'courts' : 'standings')
  useBigText()   // 첫 화면에서 켠 '글씨 크게 보기' 유지
  const [teamConfig, setTeamConfig] = useState<EventTeamConfig | null>(null)
  const [clubs, setClubs] = useState<Club[]>([])
  const [ties, setTies] = useState<TieWithClubs[]>([])
  const [groups, setGroups] = useState<any[]>([])
  const [standingsMap, setStandingsMap] = useState<Record<string, StandingWithClub[]>>({})

  const [teamDivisions, setTeamDivisions] = useState<Division[]>([])
  const [selectedTeamDiv, setSelectedTeamDiv] = useState<string>('')
  // ✅ [FIX] venues — 코트명 변환에 필요
  const [venues, setVenues] = useState<Venue[]>([])

  // 이름 검색 (개인전 조편성·토너먼트·경기결과 공용). nameIndex = 부서별 팀 이름 — 다른 부서에 있는지 알려주기 위함
  const [searchInput, setSearchInput] = useState('')
  const [nameIndex, setNameIndex] = useState<Record<string, string[]> | null>(null)
  const q = normSearch(searchInput)
  const searching = q.length > 0
  useEffect(() => {
    if (!searching || nameIndex) return
    let off = false
    ;(async () => {
      const [g, m] = await Promise.all([
        supabase.from('v_group_board').select('division_id, team_name').eq('event_id', eventId),
        supabase.from('v_matches_with_teams').select('division_id, team_a_name, team_b_name').eq('event_id', eventId),
      ])
      if (off || (g.error && m.error)) return
      const sets: Record<string, Set<string>> = {}
      const add = (d?: string | null, n?: string | null) => {
        if (!d || !n || n === 'TBD' || n === 'BYE') return
        ;(sets[d] ||= new Set()).add(n)
      }
      for (const r of (g.data || []) as any[]) add(r.division_id, r.team_name)
      for (const r of (m.data || []) as any[]) { add(r.division_id, r.team_a_name); add(r.division_id, r.team_b_name) }
      const idx: Record<string, string[]> = {}
      for (const d of Object.keys(sets)) idx[d] = Array.from(sets[d])
      setNameIndex(idx)
    })()
    return () => { off = true }
  }, [searching, nameIndex, eventId])

  useEffect(() => {
    (async () => {
      // ✅ events + divisions 병렬 로드
      const [{ data: ev }, { data: divs }] = await Promise.all([
        supabase.from('events').select('*').eq('id', eventId).single(),
        supabase.from('divisions').select('*').eq('event_id', eventId).order('sort_order'),
      ])
      setEvent(ev)
      if (ev?.event_type === 'team') setMode('team')
      else setMode('individual')

      const allDivs = divs || []
      setDivisions(allDivs)
      setTeamDivisions(allDivs)

      // ✅ dateFilter(쿼리스트링)가 있으면 해당 날짜 부서만, 없으면 전체
      const filtered = dateFilter
        ? allDivs.filter((d: any) => d.match_date === dateFilter)
        : allDivs
      const firstDiv = filtered[0] || allDivs[0]
      if (firstDiv) { setActiveDivision(firstDiv.id); setSelectedTeamDiv(firstDiv.id) }

      // ✅ 개인전이면 팀 데이터 로드 스킵
      if (ev?.event_type === 'team' || ev?.event_type === 'both') {
        await loadTeamData(firstDiv?.id)
      }
      setLoading(false)
      logAccess(eventId, 'event_detail')
    })()
  }, [eventId])

  useEffect(() => {
    if (!eventId || loading) return
    if (mode === 'individual') logAccess(eventId, 'event_detail', iTab)
  }, [iTab, mode, eventId, loading])

  useEffect(() => {
    if (!eventId || loading) return
    if (mode === 'team') logAccess(eventId, 'event_detail', `team_${tTab}`)
  }, [tTab, mode, eventId, loading])

  const loadTeamData = useCallback(async (divisionId?: string) => {
    const divId = divisionId || selectedTeamDiv || undefined
    const [cfg, clubList, tieList, venueRes] = await Promise.all([
      fetchEventTeamConfig(eventId),
      fetchClubs(eventId, divId || null),
      fetchTies(eventId),
      // ✅ [FIX] venues 로드 — 코트명 변환용
      supabase.from('venues').select('id, name, short_name, court_count').eq('event_id', eventId).order('created_at'),
    ])
    setTeamConfig(cfg)
    setClubs(clubList)
    setVenues((venueRes.data || []) as Venue[])
    const filteredTies = divId ? tieList.filter((t: any) => (t as any).division_id === divId) : tieList
    setTies(filteredTies)

    const map: Record<string, StandingWithClub[]> = {}
    // 부서마다 진행방식이 다를 수 있음 (divisions.format → 없으면 대회 설정)
    const { data: divRow } = divId
      ? await supabase.from('divisions').select('*').eq('id', divId).single()
      : { data: null }
    if (divisionTeamFormat(divRow as any, cfg?.team_format) === 'full_league') {
      setGroups([])
      // 부서별 풀리그 — 선택한 부서 것만 (섞이면 1위가 여러 팀으로 보임)
      map['full'] = await fetchStandings(eventId, null, divId || null)
    } else {
      const { data: grps } = await supabase.from('groups').select('*').eq('event_id', eventId).order('group_num')
      const filteredGrps = divId ? (grps || []).filter((g: any) => g.division_id === divId) : (grps || [])
      setGroups(filteredGrps)
      // ✅ 병렬 fetch + 순서 보장 (group_num 정렬 그대로 map에 삽입)
      const results = await Promise.all(
        filteredGrps.map(async (g: any) => ({ id: g.id, standings: await fetchStandings(eventId, g.id) }))
      )
      for (const r of results) map[r.id] = r.standings
    }
    setStandingsMap(map)
  }, [eventId, selectedTeamDiv])

  async function handleTeamDivChange(divId: string) {
    setSelectedTeamDiv(divId)
    await loadTeamData(divId)
  }

  useEffect(() => {
    if (mode !== 'team') return
    const interval = setInterval(ifVisible(() => loadTeamData()), 30000)
    return () => clearInterval(interval)
  }, [mode, loadTeamData])

  if (loading) return <div className="min-h-screen flex items-center justify-center bg-page text-faint">불러오는 중...</div>
  if (!event)  return <div className="min-h-screen flex items-center justify-center bg-page text-faint">대회를 찾을 수 없습니다.</div>

  // ✅ 준비중 잠금 화면
  if (event.status === 'preparing') {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center p-8 bg-page text-body">
        <div className="text-center max-w-sm">
          <div className="mx-auto mb-5 w-16 h-16 rounded-full bg-soft2 text-ink flex items-center justify-center">
            <Icon name="lock" size={30} />
          </div>
          <h1 className="text-[22px] font-extrabold tracking-tight break-keep mb-1.5">{event.name}</h1>
          <p className="tnum text-sub text-[15px]">{event.date}{event.location ? ` · ${event.location}` : ''}</p>
          <div className="mt-6 bg-waitSoft rounded-[20px] px-6 py-5">
            <p className="text-wait font-bold text-base mb-1">준비중인 대회입니다</p>
            <p className="text-wait text-sm">대회 준비가 완료되면 열람이 가능합니다.</p>
          </div>
          <Link href="/events" className="mt-6 inline-flex items-center gap-1 min-h-[44px] text-[15px] font-bold text-sub">
            <Icon name="chevronLeft" size={16} />대회 목록으로
          </Link>
        </div>
      </div>
    )
  }

  const individualTabs: { key: IndividualTab; label: string }[] = [
    { key: 'groups', label: '조편성' },
    { key: 'tournament', label: '토너먼트' },
    { key: 'results', label: '경기결과' },
    { key: 'courts', label: '코트현황' },
  ]
  const teamTabs: { key: TeamTab; label: string }[] = [
    { key: 'standings', label: '순위' },
    { key: 'matches', label: '경기결과' },
    { key: 'bracket', label: '토너먼트' },
    { key: 'courts', label: '코트현황' },
  ]

  const liveTies = ties.filter(t => t.status === 'in_progress')

  // 이름 검색: 부서별로 몇 팀이 맞는지 (dateFilter 가 있으면 그 날짜 부서만)
  const searchOn = mode === 'individual' && iTab !== 'courts'
  const searchDivs = dateFilter ? divisions.filter((d: any) => d.match_date === dateFilter) : divisions
  const hitCount = (divId: string) => (nameIndex?.[divId] || []).filter(n => hitSearch(n, q)).length
  const hitsHere = searching && nameIndex ? hitCount(activeDivision) : 0
  const hitsElsewhere = searching && nameIndex
    ? searchDivs.filter(d => d.id !== activeDivision).map(d => ({ d, n: hitCount(d.id) })).filter(x => x.n > 0)
    : []

  return (
    <PlayerDetailProvider>
    <div className="min-h-screen bg-page text-body">
      <header className="sticky top-0 z-10 bg-page">
        <div className="bg-ink text-white">
          <div className="max-w-5xl mx-auto pl-2 pr-4 py-2.5 flex items-center gap-1">
            <Link href="/events" aria-label="대회 목록으로" className="shrink-0 w-11 h-11 flex items-center justify-center rounded-full">
              <Icon name="chevronLeft" size={20} />
            </Link>
            <div className="flex-1 min-w-0">
              <h1 className="font-extrabold text-lg leading-tight tracking-tight break-keep">{event.name}</h1>
              <p className="tnum text-sm text-white/75">{event.date}{event.location ? ` · ${event.location}` : ''}</p>
            </div>
            {event.event_type && event.event_type !== 'both' && (
              <span className="shrink-0 text-[13px] font-extrabold px-[11px] py-1 rounded-full bg-ball text-ink">
                {event.event_type === 'team' ? '단체전' : '개인전'}
              </span>
            )}
          </div>
        </div>

        <div className="max-w-5xl mx-auto px-4 pt-3 pb-2.5">
          {(!event.event_type || event.event_type === 'both') && (
            <div className="grid grid-cols-2 gap-[3px] bg-soft2 rounded-[14px] p-[3px] mb-2.5">
              {(['individual', 'team'] as Mode[]).map(k => (
                <button key={k} onClick={() => setMode(k)} aria-pressed={mode === k}
                  className={`min-h-[40px] rounded-[11px] text-[15px] font-bold ${mode === k ? 'bg-white text-ink' : 'text-sub'}`}>
                  {k === 'individual' ? '개인전' : '단체전'}
                </button>
              ))}
            </div>
          )}

          {mode === 'individual' && iTab !== 'courts' && (() => {
            // dateFilter 있으면 해당 날짜 부서만, 없으면 전체
            const visibleDivs = dateFilter
              ? divisions.filter((d: any) => d.match_date === dateFilter)
              : divisions
            if (visibleDivs.length <= 1) return null
            return (
              <div className="flex gap-1.5 overflow-x-auto hide-scrollbar -mx-4 px-4 mb-2.5">
                {visibleDivs.map(d => (
                  <button key={d.id} onClick={() => setActiveDivision(d.id)} aria-pressed={activeDivision === d.id}
                    className={`${DIV_CHIP} ${activeDivision === d.id ? DIV_CHIP_ON : DIV_CHIP_OFF}`}>
                    {d.name}
                  </button>
                ))}
              </div>
            )
          })()}

          {mode === 'team' && tTab !== 'courts' && (() => {
            const visibleDivs = dateFilter
              ? teamDivisions.filter((d: any) => d.match_date === dateFilter)
              : teamDivisions
            if (visibleDivs.length <= 1) return null
            return (
              <div className="flex gap-1.5 overflow-x-auto hide-scrollbar -mx-4 px-4 mb-2.5">
                {visibleDivs.map(d => (
                  <button key={d.id} onClick={() => handleTeamDivChange(d.id)} aria-pressed={selectedTeamDiv === d.id}
                    className={`${DIV_CHIP} ${selectedTeamDiv === d.id ? DIV_CHIP_ON : DIV_CHIP_OFF}`}>
                    {d.name}
                  </button>
                ))}
              </div>
            )
          })()}

          <div className="grid grid-cols-4 gap-[3px] bg-white rounded-2xl p-1" role="tablist">
            {mode === 'individual' ? (
              individualTabs.map(t => (
                <button key={t.key} role="tab" aria-selected={iTab === t.key} onClick={() => setITab(t.key)}
                  className={`min-h-[44px] rounded-xl text-[15px] font-bold tracking-tight ${iTab === t.key ? 'bg-ink text-white' : 'text-sub'}`}>
                  {t.label}
                </button>
              ))
            ) : (
              teamTabs.map(t => (
                <button key={t.key} role="tab" aria-selected={tTab === t.key} onClick={() => setTTab(t.key)}
                  className={`min-h-[44px] rounded-xl text-[15px] font-bold tracking-tight ${tTab === t.key ? 'bg-ink text-white' : 'text-sub'}`}>
                  {t.label}
                </button>
              ))
            )}
          </div>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-4 pt-1.5 pb-8">
        <NameSearchContext.Provider value={searchOn ? q : ''}>
        {searchOn && (
          <div className="mb-4">
            <div className="flex items-center gap-2 min-h-[48px] pl-3.5 pr-1.5 bg-white border-[1.5px] border-line rounded-[14px] focus-within:border-ink2">
              <Icon name="search" size={19} className="text-faint" />
              <input type="text" value={searchInput} onChange={e => setSearchInput(e.target.value)}
                placeholder="이름 검색 (선수 이름 또는 클럽)" enterKeyHint="search" aria-label="이름 검색"
                onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
                className="flex-1 min-w-0 bg-transparent text-base text-body placeholder:text-faint focus:outline-none" />
              {searchInput && (
                <button onClick={() => setSearchInput('')} aria-label="검색 지우기"
                  className="shrink-0 w-9 h-9 flex items-center justify-center rounded-full text-faint">
                  <Icon name="close" size={16} />
                </button>
              )}
            </div>
            {searching && nameIndex && (
              <div className="mt-2 px-1 flex items-center gap-1.5 flex-wrap text-[13.5px]">
                {hitsHere === 0 && hitsElsewhere.length === 0 ? (
                  <span className="text-live font-semibold">검색한 이름을 찾지 못했습니다.</span>
                ) : (<>
                  <span className={hitsHere > 0 ? 'text-ink font-bold' : 'text-faint'}>
                    {hitsHere > 0 ? `이 부서 ${hitsHere}팀` : '이 부서에는 없음'}
                  </span>
                  {hitsElsewhere.length > 0 && <span className="text-faint ml-1">다른 부서</span>}
                  {hitsElsewhere.map(({ d, n }) => (
                    <button key={d.id} onClick={() => setActiveDivision(d.id)}
                      className="min-h-[32px] px-3 rounded-full bg-soft2 text-ink font-bold">
                      {d.name} {n}팀
                    </button>
                  ))}
                </>)}
              </div>
            )}
          </div>
        )}
        {mode === 'individual' && (<>
          {iTab === 'groups'     && <GroupsView eventId={eventId} divisionId={activeDivision} />}
          {iTab === 'tournament' && <TournamentView eventId={eventId} divisionId={activeDivision} />}
          {iTab === 'results'    && <ResultsView eventId={eventId} divisionId={activeDivision} />}
          {iTab === 'courts'     && <CourtBoard eventId={eventId} initialDate={dateFilter ?? undefined} />}
        </>)}

        {mode === 'team' && (<>
          {liveTies.length > 0 && (
            <div className="bg-liveSoft rounded-[20px] p-3.5 mb-4">
              <div className="flex items-center gap-2 mb-2.5 px-0.5">
                <span className="w-2 h-2 rounded-full bg-live animate-pulse" />
                <h2 className="font-extrabold text-[15px] text-[#8f2419]">지금 진행 중인 경기</h2>
                <span className="tnum text-[13px] font-bold text-live ml-auto">{liveTies.length}경기</span>
              </div>
              <div className="space-y-2">
                {liveTies.map(tie => (
                  <div key={tie.id} className="bg-white rounded-2xl px-3.5 py-3 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-bold text-[15px]">{tie.club_a?.name}</span>
                        <span className="text-faint text-[13px]">vs</span>
                        <span className="font-bold text-[15px]">{tie.club_b?.name}</span>
                      </div>
                      {tie.court_number && (
                        <span className="text-[13px] font-semibold bg-soft2 text-ink px-2.5 py-0.5 rounded-full mt-1.5 inline-block">
                          {courtNumToName(tie.court_number, venues)}
                        </span>
                      )}
                    </div>
                    <div className="tnum shrink-0 text-2xl font-black text-live">
                      {tie.club_a_rubbers_won} - {tie.club_b_rubbers_won}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {tTab === 'standings' && <TeamStandingsView standingsMap={standingsMap} groups={groups} />}
          {tTab === 'matches'   && <TeamMatchesView ties={ties} venues={venues} />}
          {tTab === 'bracket'   && <TeamBracketView ties={ties} />}
          {tTab === 'courts'    && <CourtBoard eventId={eventId} initialDate={dateFilter ?? undefined} />}

          <div className="text-center mt-6">
            <button onClick={() => loadTeamData()}
              className="inline-flex items-center gap-1.5 min-h-[44px] px-4 rounded-full bg-white text-sm font-bold text-sub">
              <Icon name="refresh" size={16} />새로고침
            </button>
            <p className="text-[13px] text-faint mt-2">30초마다 자동으로 새로 고칩니다</p>
          </div>
        </>)}
        </NameSearchContext.Provider>
      </main>
    </div>
    </PlayerDetailProvider>
  )
}

// =====================================
// 개인전 뷰
// =====================================
function GroupsView({ eventId, divisionId }: { eventId: string; divisionId: string }) {
  const [data, setData] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const q = useNameSearch()
  useEffect(() => {
    setLoading(true)
    Promise.all([
      supabase.from('v_group_board').select('*').eq('event_id', eventId).eq('division_id', divisionId)
        .order('group_num').order('team_num'),
      // 조 내 순번(seq): 운영자 조편성 화면·코트 경기 순서(1v2 → …)와 같은 번호를 보여주기 위해
      supabase.from('group_members').select('group_id, team_id, seq').eq('event_id', eventId).eq('division_id', divisionId),
    ]).then(([{ data: rows }, { data: mem }]: [{ data: any[] | null }, { data: any[] | null }]) => {
        const seqMap = new Map<string, number>()
        for (const m of (mem || [])) if (m.seq != null) seqMap.set(`${m.group_id}|${m.team_id}`, m.seq)
        const map = new Map<string, { label: string; num: number; teams: any[] }>()
        for (const r of (rows || [])) {
          if (!map.has(r.group_id)) map.set(r.group_id, { label: r.group_label, num: r.group_num, teams: [] })
          map.get(r.group_id)!.teams.push(r)
        }
        for (const g of map.values()) {
          g.teams = g.teams.map((t, i) => ({ t, i })).sort((a, b) => {
            const sa = seqMap.get(`${a.t.group_id}|${a.t.team_id}`) ?? 999, sb = seqMap.get(`${b.t.group_id}|${b.t.team_id}`) ?? 999
            return sa - sb || a.i - b.i
          }).map(x => x.t)
        }
        setData(Array.from(map.values()).sort((a, b) => a.num - b.num))
        setLoading(false)
      })
  }, [eventId, divisionId])
  if (loading) return <p className="text-center py-10 text-faint">불러오는 중...</p>
  if (!data.length) return <p className="text-center py-10 text-faint">아직 조편성이 없습니다.</p>
  // 이름 검색: 그 이름이 있는 조만
  const shown = q ? data.filter(g => g.teams.some((t: any) => hitSearch(t.team_name, q))) : data
  if (!shown.length) return <p className="text-center py-10 text-faint">이 부서 조편성에 검색한 이름이 없습니다.</p>
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
      {shown.map(g => (
        <div key={g.label} className={CARD}>
          <div className="flex items-center justify-between px-4 pt-3 pb-2">
            <b className="text-[17px] font-extrabold tracking-tight">{g.label}</b>
            <span className="tnum text-[13.5px] text-sub">{g.teams.length}팀</span>
          </div>
          {g.teams.map((t: any, i: number) => (
            <div key={t.team_id} className="flex items-center gap-3 min-h-[54px] px-4 py-2 border-t border-line">
              <span className={`${RANK} bg-soft2 text-ink flex-shrink-0`}>{i + 1}</span>
              <PlayerPair raw={t.team_name} />
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}

function TournamentView({ eventId, divisionId }: { eventId: string; divisionId: string }) {
  const [matches, setMatches] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [isLeague, setIsLeague] = useState(false)
  const q = useNameSearch()
  useEffect(() => {
    setLoading(true)
    supabase.from('divisions').select('*').eq('id', divisionId).single()
      .then(({ data }: { data: any }) => setIsLeague(data?.format === 'full_league'))
    // ✅ v_matches_with_teams 뷰 사용 → team_a_name, team_b_name 포함
    supabase.from('v_matches_with_teams').select('*')
      .eq('event_id', eventId).eq('division_id', divisionId).eq('stage', 'FINALS')
      .order('slot')
      .then(({ data }: { data: any[] | null }) => {
        // TournamentBracket이 기대하는 match_id 필드로 매핑
        const mapped = (data || []).map((m: any) => ({
          ...m,
          match_id: m.id,  // TournamentBracket은 match_id 사용
        }))
        setMatches(mapped)
        setLoading(false)
      })
  }, [eventId, divisionId])
  if (loading) return <p className="text-center py-10 text-faint">불러오는 중...</p>
  if (!matches.length) return (
    <p className="text-center py-10 text-faint">
      {isLeague ? '풀리그 부서입니다 — 본선 없이 리그 순위로 입상이 정해집니다. (경기결과 탭의 순위)' : '아직 토너먼트가 없습니다.'}
    </p>
  )
  const noHit = !!q && !matches.some(m => hitSearch(m.team_a_name, q) || hitSearch(m.team_b_name, q))
  return (<>
    {noHit && (
      <p className="text-center text-[13.5px] text-sub bg-soft2 rounded-[14px] px-3 py-2.5 mb-3">
        이 부서 본선 대진표에 검색한 이름이 없습니다. (본선 자리가 아직 안 정해졌거나 예선 탈락)
      </p>
    )}
    <TournamentBracket matches={matches} />
  </>)
}

// ✅ ResultsView — 조별 순위 + 경기결과 목록
function ResultsView({ eventId, divisionId }: { eventId: string; divisionId: string }) {
  const [matches, setMatches] = useState<any[]>([])
  const [groups, setGroups]   = useState<any[]>([])
  const [standings, setStandings] = useState<Record<string, any[]>>({})
  const [league, setLeague] = useState<Record<string, LeagueBoard> | null>(null)
  const [loading, setLoading] = useState(true)
  const [view, setView] = useState<'standings' | 'matches'>('standings')
  const q = useNameSearch()

  useEffect(() => {
    if (!divisionId) return
    setLoading(true)
    ;(async () => {
      const { data: mData } = await supabase
        .from('v_matches_with_teams').select('*')
        .eq('event_id', eventId).eq('division_id', divisionId)
        .eq('status', 'FINISHED').neq('score', 'BYE')
        .order('updated_at', { ascending: false }).limit(100)
      setMatches(mData || [])

      const { data: gData } = await supabase
        .from('groups').select('*')
        .eq('event_id', eventId).eq('division_id', divisionId)
        .order('group_num')
      setGroups(gData || [])

      // 풀리그 부서: 승수 → 승자승 → 게임득실 → 운영자 지정 순위, 끝나면 입상 표시
      const { data: dRow } = await supabase.from('divisions').select('*').eq('id', divisionId).single()
      if ((dRow as any)?.format === 'full_league' && gData?.length) {
        const lmap: Record<string, LeagueBoard> = {}
        for (const g of gData) {
          const [{ data: mem }, { data: board }, { data: gm }] = await Promise.all([
            supabase.from('group_members').select('team_id, manual_rank').eq('group_id', g.id),
            supabase.from('v_group_board').select('team_id, team_name').eq('group_id', g.id),
            supabase.from('matches').select('status, score, team_a_id, team_b_id, winner_team_id').eq('group_id', g.id).eq('stage', 'GROUP'),
          ])
          const nameOf = new Map((board || []).map((b: any) => [b.team_id, b.team_name]))
          const ms = (gm || []).filter((m: any) => m.score !== 'BYE')
          lmap[g.id] = {
            rows: computeLeagueStandings((mem || []).map((m: any) => ({ team_id: m.team_id, team_name: nameOf.get(m.team_id) || '', manual_rank: m.manual_rank })), ms),
            done: leagueAllFinished(ms), finished: ms.filter((m: any) => m.status === 'FINISHED').length, total: ms.length,
          }
        }
        setLeague(lmap)
      } else setLeague(null)

      const map: Record<string, any[]> = {}
      await Promise.all((gData || []).map(async (g: any) => {
        const { data: sData } = await supabase
          .from('v_matches_with_teams').select('*')
          .eq('event_id', eventId).eq('group_id', g.id)
          .eq('status', 'FINISHED').neq('score', 'BYE')
        const teamMap: Record<string, { name: string; win: number; lose: number; scored: number; against: number }> = {}
        for (const m of (sData || [])) {
          if (!teamMap[m.team_a_id]) teamMap[m.team_a_id] = { name: m.team_a_name, win:0, lose:0, scored:0, against:0 }
          if (!teamMap[m.team_b_id]) teamMap[m.team_b_id] = { name: m.team_b_name, win:0, lose:0, scored:0, against:0 }
          // w.o 는 승패만 (게임 득실 0)
          let [sa, sb] = parseScorePair(m.score) ?? [0, 0]
          if (m.winner_team_id === m.team_a_id && sa < sb) { [sa, sb] = [sb, sa] }
          if (m.winner_team_id === m.team_b_id && sb < sa) { [sa, sb] = [sb, sa] }
          if (m.winner_team_id === m.team_a_id) {
            teamMap[m.team_a_id].win++; teamMap[m.team_b_id].lose++
          } else if (m.winner_team_id === m.team_b_id) {
            teamMap[m.team_b_id].win++; teamMap[m.team_a_id].lose++
          }
          teamMap[m.team_a_id].scored  += sa; teamMap[m.team_a_id].against += sb
          teamMap[m.team_b_id].scored  += sb; teamMap[m.team_b_id].against += sa
        }
        map[g.id] = Object.values(teamMap).sort((a, b) =>
          b.win - a.win || (b.scored - b.against) - (a.scored - a.against)
        )
      }))
      setStandings(map)
      setLoading(false)
    })()
  }, [eventId, divisionId])

  // 이름 검색: 그 이름이 나온 경기 / 그 이름이 있는 조만
  const shownMatches  = q ? matches.filter(m => hitSearch(m.team_a_name, q) || hitSearch(m.team_b_name, q)) : matches
  const groupMatches  = shownMatches.filter(m => m.stage === 'GROUP')
  const finalsMatches = shownMatches.filter(m => m.stage === 'FINALS')
  const shownGroups   = q ? groups.filter(g => (standings[g.id] || []).some(t => hitSearch(t.name, q))) : groups

  if (loading) return <p className="text-center py-10 text-faint">불러오는 중...</p>

  return (
    <div className="space-y-2.5">
      {/* 보기 전환 */}
      <div className="grid grid-cols-2 gap-[3px] bg-soft2 rounded-[14px] p-[3px]">
        <button onClick={() => setView('standings')} aria-pressed={view === 'standings'}
          className={`min-h-[42px] rounded-[11px] text-[15px] font-bold ${view === 'standings' ? 'bg-white text-ink' : 'text-sub'}`}>
          조별 순위
        </button>
        <button onClick={() => setView('matches')} aria-pressed={view === 'matches'}
          className={`tnum min-h-[42px] rounded-[11px] text-[15px] font-bold ${view === 'matches' ? 'bg-white text-ink' : 'text-sub'}`}>
          경기 결과 ({shownMatches.length})
        </button>
      </div>

      {/* 풀리그 순위 */}
      {view === 'standings' && league && groups.map(g => league[g.id] && (
        <LeagueTable key={g.id} board={league[g.id]} />
      ))}

      {/* 조별 순위 */}
      {view === 'standings' && !league && (
        <div className="space-y-2.5">
          {groups.length === 0 && <p className="text-center py-8 text-faint">조편성 데이터가 없습니다.</p>}
          {q && groups.length > 0 && shownGroups.length === 0 && (
            <p className="text-center py-8 text-faint">이 부서 조별 순위에 검색한 이름이 없습니다. (아직 끝난 경기가 없을 수 있어요)</p>
          )}
          {shownGroups.map(g => {
            const ranked = standings[g.id] || []
            if (ranked.length === 0) return null
            return (
              <div key={g.id} className={CARD}>
                <div className="px-4 pt-3 pb-1.5 text-[17px] font-extrabold tracking-tight">{g.group_label}</div>
                <table className="tnum w-full text-[15px]">
                  <thead>
                    <tr>
                      <th className={`${TH} pl-4 text-left w-[50px]`}>순위</th>
                      <th className={`${TH} text-left`}>팀</th>
                      <th className={`${TH} text-center w-9`}>승</th>
                      <th className={`${TH} text-center w-9`}>패</th>
                      <th className={`${TH} pr-4 text-center w-14`}>득실</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ranked.map((t, i) => {
                      const diff = t.scored - t.against
                      const isFirst = i === 0
                      const isTied = i > 0 && ranked[i-1].win === t.win && (ranked[i-1].scored - ranked[i-1].against) === diff
                      return (
                        <tr key={t.name} className="border-t border-line">
                          <td className="pl-4 pr-2 py-2.5">
                            <span className={`${RANK} ${
                              isFirst && !isTied ? 'bg-ink text-ball'
                              : i === 1 && !isTied ? 'bg-soft2 text-ink'
                              : 'bg-page text-sub'}`}>{i + 1}</span>
                          </td>
                          <td className="px-2 py-2.5">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <PlayerPair raw={t.name} winner={isFirst && !isTied} />
                              {isTied && (
                                <span className={`${TAG} ml-1 bg-waitSoft text-wait flex-shrink-0`}>동률</span>
                              )}
                            </div>
                          </td>
                          <td className="px-2 py-2.5 text-center font-bold text-ink">{t.win}</td>
                          <td className="px-2 py-2.5 text-center text-sub">{t.lose}</td>
                          <td className="pl-2 pr-4 py-2.5 text-center">
                            <span className={diffClass(diff)}>
                              {diff > 0 ? '+' : ''}{diff}
                            </span>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )
          })}
        </div>
      )}

      {/* 경기 결과 목록 */}
      {view === 'matches' && (
        <div className="space-y-4">
          {finalsMatches.length > 0 && (
            <div>
              <h3 className="mx-1 mb-2 text-[15px] font-extrabold text-sub">본선</h3>
              <div className="space-y-2">
                {finalsMatches.map(m => (
                  <MatchResultRow key={m.id} m={m} />
                ))}
              </div>
            </div>
          )}
          {groupMatches.length > 0 && (
            <div>
              <h3 className="mx-1 mb-2 text-[15px] font-extrabold text-sub">예선</h3>
              <div className="space-y-2">
                {groupMatches.map(m => (
                  <MatchResultRow key={m.id} m={m} />
                ))}
              </div>
            </div>
          )}
          {shownMatches.length === 0 && (
            <p className="text-center py-8 text-faint">{q && matches.length > 0 ? '검색한 이름의 완료된 경기가 없습니다.' : '완료된 경기가 없습니다.'}</p>
          )}
        </div>
      )}
    </div>
  )
}

interface LeagueBoard { rows: LeagueRow[]; done: boolean; finished: number; total: number }

function LeagueTable({ board }: { board: LeagueBoard }) {
  const n = board.rows.length
  // 끝난 리그: 1위 짙은 녹색, 2~4위(입상) 옅은 녹색 동그라미
  const rankClass = (rank: number | null) => !board.done || rank == null ? 'bg-page text-sub'
    : rank === 1 ? 'bg-ink text-ball' : rank <= 4 ? 'bg-soft2 text-ink' : 'bg-page text-sub'
  return (
    <div className={CARD}>
      <div className="flex items-center justify-between px-4 pt-3 pb-1.5">
        <b className="text-[17px] font-extrabold tracking-tight">풀리그 {board.done ? '최종 순위' : '순위'}</b>
        <span className="tnum text-[13.5px] text-sub">{board.finished}/{board.total}경기</span>
      </div>
      <table className="tnum w-full text-[15px]">
        <thead>
          <tr>
            <th className={`${TH} pl-4 text-left w-[50px]`}>순위</th>
            <th className={`${TH} text-left`}>팀</th>
            <th className={`${TH} text-center w-9`}>승</th>
            <th className={`${TH} text-center w-9`}>패</th>
            <th className={`${TH} pr-4 text-center w-14`}>득실</th>
          </tr>
        </thead>
        <tbody>
          {board.rows.map((t, i) => {
            const place = board.done && t.rank != null ? leaguePlacement(t.rank, n).report : ''
            return (
              <tr key={t.team_id} className="border-t border-line">
                <td className="pl-4 pr-2 py-2.5">
                  <span className={`${RANK} ${rankClass(t.rank)}`}>{t.rank ?? i + 1}</span>
                </td>
                <td className="px-2 py-2.5">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <PlayerPair raw={t.team_name} winner={board.done && t.rank === 1} />
                    {place && place !== '참가' && (
                      <span className={`${TAG} bg-ball text-ink flex-shrink-0`}>{place}</span>
                    )}
                    {t.rank == null && t.tied && (
                      <span className={`${TAG} bg-waitSoft text-wait flex-shrink-0`}>동률</span>
                    )}
                  </div>
                </td>
                <td className="px-2 py-2.5 text-center font-bold text-ink">{t.wins}</td>
                <td className="px-2 py-2.5 text-center text-sub">{t.losses}</td>
                <td className="pl-2 pr-4 py-2.5 text-center">
                  <span className={diffClass(t.game_diff)}>
                    {t.game_diff > 0 ? '+' : ''}{t.game_diff}
                  </span>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      <p className="text-[13px] text-faint px-4 pt-2 pb-3 border-t border-line">순위: 승수 → 승자승 → 게임득실</p>
    </div>
  )
}

function MatchResultRow({ m }: { m: any }) {
  const aWon = m.winner_team_id === m.team_a_id
  const bWon = m.winner_team_id === m.team_b_id

  // ✅ 승자를 항상 왼쪽으로 (점수도 승자:패자 순으로 조정)
  const leftName  = aWon ? m.team_a_name : m.team_b_name
  const rightName = aWon ? m.team_b_name : m.team_a_name
  const leftWon   = !!(m.winner_team_id)  // 왼쪽은 항상 승자 (winner 있을 때)
  const rightWon  = false

  // ✅ 점수를 항상 승자:패자 순으로 표시
  // DB score 저장 방식이 혼재 (개인PIN=team_a:team_b 고정, 마스터PIN=직접입력)
  // → 두 숫자 중 높은 쪽을 승자 점수로 간주, 항상 높은쪽:낮은쪽 순으로 표시
  let displayScore = m.score
  if (m.winner_team_id && m.score && m.score.includes(':') && !isWalkoverScore(m.score)) {
    const parts = m.score.split(':')
    const s0 = parseInt(parts[0], 10)
    const s1 = parseInt(parts[1], 10)
    if (!isNaN(s0) && !isNaN(s1)) {
      const high = Math.max(s0, s1)
      const low  = Math.min(s0, s1)
      displayScore = `${high}:${low}`
    }
  }

  // winner_team_id 없으면 그냥 원래 순서
  const noWinner = !m.winner_team_id
  // "6:4" 처럼 숫자 두 개면 팀 옆에 하나씩, 그 밖(w.o 등)은 윗줄에 그대로 표시
  const pair = typeof displayScore === 'string' && /^\d+\s*:\s*\d+$/.test(displayScore.trim())
    ? displayScore.split(':').map((x: string) => x.trim()) : null
  return (
    <div className="bg-white rounded-[18px] px-3.5 pt-2.5 pb-1">
      <div className="tnum flex items-center justify-between gap-2 text-[13px] text-sub">
        <span>{m.group_label || m.round} · {m.match_num}</span>
        <span className="flex items-center gap-2">
          {!pair && displayScore && <span className="font-extrabold text-body">{displayScore}</span>}
          {m.court && <span className="text-ink font-bold">{m.court}</span>}
        </span>
      </div>
      {/* 폰에서 이름이 잘리지 않게 한 줄에 한 팀씩 (위 = 승자) */}
      <div className="flex items-center gap-2.5 min-h-[46px] py-1.5">
        <div className="flex-1 min-w-0">
          <PlayerPair
            raw={noWinner ? m.team_a_name : leftName}
            winner={noWinner ? aWon : leftWon}
            trophy={noWinner ? aWon : leftWon}
          />
        </div>
        {pair && <span className={`tnum w-7 text-center text-xl font-black flex-shrink-0 ${noWinner ? 'text-body' : 'text-accent'}`}>{pair[0]}</span>}
      </div>
      <div className="flex items-center gap-2.5 min-h-[46px] py-1.5 border-t border-line">
        <div className="flex-1 min-w-0">
          <PlayerPair
            raw={noWinner ? m.team_b_name : rightName}
            winner={noWinner ? bWon : rightWon}
            trophy={false}
          />
        </div>
        {pair && <span className={`tnum w-7 text-center text-xl font-black flex-shrink-0 ${noWinner ? 'text-body' : 'text-faint'}`}>{pair[1]}</span>}
      </div>
    </div>
  )
}

// =====================================
// 단체전 뷰 (기존 그대로)
// =====================================
function TeamStandingsView({ standingsMap, groups }: { standingsMap: Record<string, StandingWithClub[]>; groups: any[] }) {
  if (Object.keys(standingsMap).length === 0) {
    return <p className="text-center py-10 text-faint">아직 순위 데이터가 없습니다.</p>
  }
  return (
    <div className="space-y-2.5">
      {Object.entries(standingsMap).map(([key, standings]) => {
        // ✅ 조 이름 표시: group_label 우선, 없으면 group_num→A/B/C…
        let title = '풀리그 순위'
        if (key !== 'full') {
          const g = groups.find(gg => gg.id === key)
          if (g) {
            title = g.group_label || (g.group_num ? String.fromCharCode(64 + g.group_num) + '조' : '조')
          }
        }
        return (
          <div key={key} className={CARD}>
            <div className="px-4 pt-3 pb-1.5 text-[17px] font-extrabold tracking-tight">{title}</div>
            <table className="tnum w-full text-[15px]">
              <thead>
                <tr>
                  <th className={`${TH} pl-4 text-left w-[58px]`}>순위</th>
                  <th className={`${TH} text-left`}>클럽</th>
                  <th className={`${TH} text-center w-9`}>승</th>
                  <th className={`${TH} text-center w-9`}>패</th>
                  <th className={`${TH} pr-4 text-center w-14`}>득실</th>
                </tr>
              </thead>
              <tbody>
                {standings.map(s => (
                  <tr key={s.id} className={`border-t border-line ${s.is_tied ? 'bg-waitSoft' : ''}`}>
                    <td className="pl-4 pr-2 py-2.5">
                      {s.rank != null
                        ? <span className={`${RANK} ${s.rank === 1 ? 'bg-ink text-ball' : s.rank === 2 ? 'bg-soft2 text-ink' : 'bg-page text-sub'}`}>{s.rank}</span>
                        : <span className="text-wait text-[13px] font-bold">동점</span>}
                    </td>
                    <td className="px-2 py-2.5 font-bold">
                      {s.club?.name}
                    </td>
                    <td className="px-2 py-2.5 text-center font-bold text-ink">{s.won}</td>
                    <td className="px-2 py-2.5 text-center text-sub">{s.lost}</td>
                    <td className="pl-2 pr-4 py-2.5 text-center">
                      <span className={diffClass(s.rubber_diff)}>
                        {s.rubber_diff > 0 ? '+' : ''}{s.rubber_diff}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      })}
    </div>
  )
}

function TeamMatchesView({ ties, venues }: { ties: TieWithClubs[]; venues: Venue[] }) {
  // 3팀 조: 첫 대전 전엔 남은 두 대전을 (앞 경기 승자)/(앞 경기 패자) vs 3번 으로 표시 (036)
  const tiePh = React.useMemo(() => tieGroupPlaceholders(ties as any), [ties])
  if (ties.length === 0) return <div className="text-center text-faint py-8">타이가 없습니다.</div>
  return (
    <div className="space-y-2">
      {ties.map(tie => (
        <div key={tie.id} className={`bg-white rounded-[18px] px-4 py-3.5 ${tie.is_bye ? 'opacity-50' : ''}`}>
          <div className="flex items-center justify-between mb-1.5">
            <span className="tnum text-[13px] text-sub">{getRoundLabel(tie.round || '')} #{tie.tie_order}</span>
            <span className={`text-[12.5px] font-bold px-2 py-0.5 rounded-full ${getTieStatusColor(tie.status)}`}>{getTieStatusLabel(tie.status)}</span>
          </div>
          <div className="flex items-center justify-between">
            <div className="flex-1 min-w-0">
              <span className={`text-base ${!!tie.winning_club_id && tie.winning_club_id === tie.club_a_id ? 'font-extrabold text-accent' : 'font-semibold'}`}>
                {tiePh[tie.id]?.a || tie.club_a?.name || 'TBD'}
              </span>
            </div>
            <div className="text-center px-4 flex-shrink-0">
              {tie.status === 'completed' || tie.status === 'in_progress' ? (
                <span className={`tnum text-xl font-black ${tie.status === 'in_progress' ? 'text-live' : ''}`}>
                  {tie.club_a_rubbers_won} - {tie.club_b_rubbers_won}
                </span>
              ) : tie.is_bye ? (
                <span className="text-sm text-faint">BYE</span>
              ) : (
                <span className="text-sm text-faint">vs</span>
              )}
            </div>
            <div className="flex-1 min-w-0 text-right">
              <span className={`text-base ${!!tie.winning_club_id && tie.winning_club_id === tie.club_b_id ? 'font-extrabold text-accent' : 'font-semibold'}`}>
                {tiePh[tie.id]?.b || tie.club_b?.name || 'TBD'}
              </span>
            </div>
          </div>
          {/* ✅ [FIX] court_number → venues 기반 코트명 변환 */}
          {tie.court_number && <div className="text-[13px] font-bold text-center text-ink mt-2">{courtNumToName(tie.court_number, venues)}</div>}
          {tie.status === 'lineup_phase' && (
            <div className="text-[13px] text-center text-wait mt-2">
              라인업: {tie.club_a?.name} {tie.club_a_lineup_submitted ? '제출' : '대기 중'}
              {' · '}
              {tie.club_b?.name} {tie.club_b_lineup_submitted ? '제출' : '대기 중'}
            </div>
          )}
        </div>
      ))}
    </div>
  )
}

function TeamBracketView({ ties }: { ties: TieWithClubs[] }) {
  const ROUND_ORDER = ['round_of_32', 'round_of_16', 'quarter', 'semi', 'final']
  const roundLabels: Record<string, string> = {
    round_of_32: '32강', round_of_16: '16강', quarter: '8강', semi: '4강', final: '결승',
  }

  const tournamentTies = ties.filter(t =>
    ['round_of_32', 'round_of_16', 'quarter', 'semi', 'final'].includes(t.round || '')
  )

  if (tournamentTies.length === 0) {
    return <div className="text-center text-faint py-8">토너먼트가 아직 시작되지 않았습니다.</div>
  }

  const tiesByRound: Record<string, TieWithClubs[]> = {}
  tournamentTies.forEach(t => {
    const r = t.round || ''
    if (!tiesByRound[r]) tiesByRound[r] = []
    tiesByRound[r].push(t)
  })
  const sortedRounds = ROUND_ORDER.filter(r => tiesByRound[r])

  const finalTie = tiesByRound['final']?.[0]
  const winner = finalTie?.winning_club_id
    ? (finalTie.winning_club_id === finalTie.club_a_id ? finalTie.club_a?.name : finalTie.club_b?.name)
    : null

  return (
    <div className="space-y-4">
      {winner && (
        <div className="bg-ball text-ink rounded-[20px] px-4 py-4 flex items-center justify-center gap-3">
          <span className="w-11 h-11 rounded-full bg-ink text-ball flex items-center justify-center"><Icon name="trophy" size={22} /></span>
          <div>
            <div className="text-[13px] font-bold text-ink/75">우승</div>
            <div className="text-xl font-extrabold tracking-tight">{winner}</div>
          </div>
        </div>
      )}
      <div className="overflow-x-auto">
        <div className="flex gap-4 min-w-max pb-2">
          {sortedRounds.map((round, roundIdx) => {
            const roundTies = (tiesByRound[round] || []).sort(
              (a, b) => (a.bracket_position || 0) - (b.bracket_position || 0)
            )
            const gap = Math.pow(2, roundIdx) * 12
            return (
              <div key={round} className="flex flex-col" style={{ minWidth: 180 }}>
                <div className="text-center mb-3">
                  <span className="text-[13px] font-extrabold text-ink bg-soft2 px-3 py-1 rounded-full">
                    {roundLabels[round] || round}
                  </span>
                </div>
                <div className="flex flex-col justify-around flex-1" style={{ gap }}>
                  {roundTies.map(tie => {
                    const aWin = !!tie.winning_club_id && tie.winning_club_id === tie.club_a_id
                    const bWin = !!tie.winning_club_id && tie.winning_club_id === tie.club_b_id
                    return (
                      <div key={tie.id} className={`border-[1.5px] rounded-[14px] overflow-hidden bg-white ${
                        tie.status === 'completed' ? 'border-ink/30' :
                        tie.status === 'in_progress' ? 'border-live/50' :
                        tie.is_bye ? 'border-line bg-soft' : 'border-line'
                      }`} style={{ minHeight: 68 }}>
                        {tie.status === 'in_progress' && (
                          <div className="bg-live text-white text-[11px] font-bold px-2.5 py-0.5 flex items-center gap-1">
                            <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />LIVE
                          </div>
                        )}
                        <div className={`flex items-center justify-between px-3 py-2 text-sm ${aWin ? 'bg-soft2 font-extrabold' : ''}`}>
                          <span className="truncate">{tie.club_a?.name || (tie.is_bye && !tie.club_a_id ? 'BYE' : 'TBD')}</span>
                          {(tie.status === 'completed' || tie.status === 'in_progress') && (
                            <span className={`ml-2 font-bold flex-shrink-0 ${aWin ? 'text-ink' : tie.status === 'in_progress' ? 'text-live' : 'text-faint'}`}>
                              {tie.club_a_rubbers_won}
                            </span>
                          )}
                        </div>
                        <div className="border-t border-line" />
                        <div className={`flex items-center justify-between px-3 py-2 text-sm ${bWin ? 'bg-soft2 font-extrabold' : ''}`}>
                          <span className="truncate">{tie.club_b?.name || (tie.is_bye && !tie.club_b_id ? 'BYE' : 'TBD')}</span>
                          {(tie.status === 'completed' || tie.status === 'in_progress') && (
                            <span className={`ml-2 font-bold flex-shrink-0 ${bWin ? 'text-ink' : tie.status === 'in_progress' ? 'text-live' : 'text-faint'}`}>
                              {tie.club_b_rubbers_won}
                            </span>
                          )}
                        </div>
                        {tie.is_bye && (
                          <div className="text-center py-0.5 border-t border-line bg-soft">
                            <span className="text-[11px] text-faint">부전승</span>
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              </div>
            )
          })}
          <div className="flex flex-col justify-center" style={{ minWidth: 120 }}>
            <div className="text-center mb-3">
              <span className="text-[13px] font-extrabold text-ink bg-ball px-3 py-1 rounded-full">우승</span>
            </div>
            <div className="border-2 border-dashed border-line rounded-[14px] p-4 text-center bg-white">
              {winner
                ? <div className="font-extrabold text-ink">{winner}</div>
                : <div className="text-faint text-sm">?</div>
              }
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

