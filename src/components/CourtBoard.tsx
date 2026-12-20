'use client'
import Icon from '@/components/Icon'
import React, { useEffect, useState, useCallback, useRef } from 'react'
import { supabase } from '@/lib/supabase'
import { groupPlaceholders } from '@/lib/tournament'
import { useRefreshOnWake } from '@/hooks/useRefreshOnWake'

// 변경 확인과 별개로 전체 목록을 다시 받는 최대 간격
const FULL_RELOAD_MS = 120000

interface CourtMatch {
  id: string; match_num: string; court: string; court_order: number
  stage: string; round: string; status: string; score: string | null
  division_name: string; division_id: string
  team_a_name: string; team_b_name: string
  team_a_id: string; team_b_id: string
  winner_team_id: string | null; is_team_tie?: boolean; ended_at?: string | null
  group_label?: string | null
  group_id?: string | null; slot?: number | null   // 3팀 조 자리표시 계산용
}

// round 값 → 짧은 한국어 라벨 (대시보드와 동일 규칙)
function roundLabel(round: string): string {
  const map: Record<string, string> = {
    'GROUP': '예선', 'group': '예선', 'full_league': '리그',
    'R128': '128강', 'R64': '64강', 'R32': '32강', 'R16': '16강',
    'QF': '8강', 'SF': '4강', 'F': '결승',
    'r128': '128강', 'r64': '64강', 'r32': '32강', 'r16': '16강',
    'qf': '8강', 'sf': '4강', 'f': '결승',
    'round_of_32': '32강', 'round_of_16': '16강',
    'quarter': '8강', 'semi': '4강', 'final': '결승',
    '128강': '128강', '64강': '64강', '32강': '32강', '16강': '16강',
    '8강': '8강', '4강': '4강', '결승': '결승',
  }
  return map[round] || round
}

// 날짜·장소 선택 버튼
const FILTER_CHIP = 'min-h-[38px] px-3.5 rounded-full border-[1.5px] text-[14px] font-bold'
const FILTER_ON = 'bg-ink border-ink text-white'
const FILTER_OFF = 'bg-white border-line text-sub'

export default function CourtBoard({ eventId, initialDate }: { eventId: string; initialDate?: string }) {
  const [matches, setMatches]       = useState<CourtMatch[]>([])
  const [loading, setLoading]       = useState(true)
  const [lastUpdate, setLastUpdate] = useState<Date>(new Date())

  // 이름 검색
  const [query, setQuery]           = useState('')
  const [suggestions, setSugg]      = useState<string[]>([])
  const [showSugg, setShowSugg]     = useState(false)
  const [searchName, setSearchName] = useState<string | null>(null)
  const [dateFilter, setDateFilter] = useState<string>(initialDate || 'ALL')
  const [venueFilter, setVenueFilter] = useState<string>('ALL')
  const [divMatchDates, setDivMatchDates] = useState<Record<string, string>>({})
  // 당일 첫 경기 시작 시각: 경기장별 start_time(없으면 대회 start_time). 코트에 아직 시작된 경기가 없을 때만 표시
  const [firstStart, setFirstStart] = useState<{ byVenue: Record<string, string>; event: string }>({ byVenue: {}, event: '' })
  const inputRef = useRef<HTMLInputElement>(null)
  // 3팀 조(개인전·단체전): 첫 경기가 끝나기 전엔 남은 두 경기를 (앞 경기 승자)/(앞 경기 패자) vs 3번 으로 표시
  const placeholders = React.useMemo(() => groupPlaceholders(matches as any), [matches])
  const deco = (m: CourtMatch): CourtMatch => {
    const ph = placeholders[m.id]; if (!ph) return m
    return { ...m, team_a_name: ph.a ?? m.team_a_name, team_b_name: ph.b ?? m.team_b_name }
  }
  const suggRef  = useRef<HTMLDivElement>(null)

  // ✅ Fix: matches + ties + divisions 3개 쿼리를 Promise.all로 병렬화
  //    기존: await matches → await ties (순차, 2 round-trip)
  //    수정: Promise.all([matches, ties, divisions]) (병렬, 1 round-trip)
  const loadData = useCallback(async () => {
    const sMap: Record<string, string> = {
      pending: 'PENDING', lineup_phase: 'PENDING',
      in_progress: 'IN_PROGRESS', completed: 'FINISHED',
    }

    const [matchRes, tieRes, divRes, venueRes, grpRes, evRes] = await Promise.all([
      supabase.from('v_matches_with_teams').select('*')
        .eq('event_id', eventId).not('court', 'is', null)
        .order('court').order('court_order'),
      supabase.from('ties')
        .select('*, club_a:clubs!ties_club_a_id_fkey(name), club_b:clubs!ties_club_b_id_fkey(name)')
        .eq('event_id', eventId).not('court_number', 'is', null)
        .order('court_number').order('tie_order'),
      supabase.from('divisions').select('id, name, match_date').eq('event_id', eventId),
      supabase.from('venues').select('id, short_name, name, court_count, start_time').eq('event_id', eventId).order('created_at'),
      supabase.from('groups').select('id, group_label').eq('event_id', eventId),
      supabase.from('events').select('start_time').eq('id', eventId).maybeSingle(),
    ])
    // 불러오기 실패(폰 화면을 켠 직후 인터넷이 아직 안 붙은 경우 등) → 빈 화면으로 덮지 않고 이전 화면 유지
    if (matchRes.error || tieRes.error || venueRes.error) return
    {
      const byVenue: Record<string, string> = {}
      for (const v of (venueRes.data || []) as any[]) {
        if (v.start_time) byVenue[v.short_name || v.name] = String(v.start_time).slice(0, 5)
      }
      const evStart = (evRes.data as any)?.start_time ? String((evRes.data as any).start_time).slice(0, 5) : ''
      setFirstStart({ byVenue, event: evStart })
    }
    const grpMap: Record<string, string> = {}
    for (const g of (grpRes.data || []) as any[]) {
      if (g.group_label) grpMap[g.id] = g.group_label
    }
    const divNameMap: Record<string, string> = {}
    for (const d of (divRes.data || []) as any[]) {
      if (d.name) divNameMap[d.id] = d.name
    }

    // ✅ court_number(숫자) → short_name-N 포맷 변환 (events/[id]/page.tsx 와 동일 로직)
    const venueList = (venueRes.data || []) as { short_name: string; name: string; court_count: number }[]
    function courtNumToName(courtNumber: number): string {
      if (venueList.length === 0) return `코트-${courtNumber}`
      if (venueList.length === 1) {
        const v = venueList[0]
        return `${v.short_name || v.name}-${courtNumber}`
      }
      // 베뉴 여러 개: court_number를 글로벌 순서로 해석
      let offset = 0
      for (const v of venueList) {
        const count = v.court_count || 0
        if (courtNumber <= offset + count) {
          const localNum = courtNumber - offset
          return `${v.short_name || v.name}-${localNum}`
        }
        offset += count
      }
      // 범위 초과 시 마지막 베뉴 기준
      const last = venueList[venueList.length - 1]
      return `${last.short_name || last.name}-${courtNumber}`
    }

    const indivMatches: CourtMatch[] = ((matchRes.data as any[]) || [])
      .filter(m => m.score !== 'BYE').map(m => ({
        ...m, is_team_tie: false,
        // 본선 미정 경기는 이름이 null → 검색(.toLowerCase) 오류 방지. 단체전과 같이 'TBD'
        team_a_name: m.team_a_name || 'TBD', team_b_name: m.team_b_name || 'TBD',
      }))

    const tieMatches: CourtMatch[] = ((tieRes.data as any[]) || []).filter(t => !t.is_bye).map(t => ({
      id: 'tie_' + t.id, match_num: 'T#' + t.tie_order,
      court: courtNumToName(t.court_number),
      court_order: (t as any).court_order ?? (100 + (t.tie_order || 0)),
      stage: 'TEAM', round: t.round || 'group',
      status: sMap[t.status] || 'PENDING',
      score: (t.status === 'completed' || t.status === 'in_progress')
        ? t.club_a_rubbers_won + '-' + t.club_b_rubbers_won : null,
      division_name: t.division_id && divNameMap[t.division_id] ? divNameMap[t.division_id] : '단체전',
      division_id: t.division_id || '',
      team_a_name: t.club_a?.name || 'TBD', team_b_name: t.club_b?.name || 'TBD',
      team_a_id: t.club_a_id || '', team_b_id: t.club_b_id || '',
      winner_team_id: t.winning_club_id || null, is_team_tie: true,
      ended_at: t.ended_at ?? null,
      group_label: t.group_id ? (grpMap[t.group_id] || null) : null,
      group_id: t.round === 'group' ? (t.group_id ?? null) : null,   // 3팀 조 자리표시 (036)
    }))

    setMatches([...indivMatches, ...tieMatches])

    // divisions 날짜 맵 업데이트 (초기 로드 시만 실질적으로 변경됨)
    if (divRes.data) {
      const map: Record<string, string> = {}
      divRes.data.forEach((d: any) => { if (d.match_date) map[d.id] = d.match_date })
      setDivMatchDates(map)
    }

    setLoading(false)
    setLastUpdate(new Date())
    lastFullRef.current = Date.now()
  }, [eventId])

  // 전체 목록(경기 수백 건)을 15초마다 받으면 관람자 한 명이 시간당 10MB 넘게 쓴다.
  // 그래서 평소에는 "바뀐 게 있는지"만 작게 확인하고, 바뀌었을 때만 전체를 다시 받는다.
  //  - 개인전: 코트 배정된 경기 수 + 가장 최근 수정 시각 (matches.updated_at 은 수정 때마다 자동 갱신)
  //  - 단체전: 수정 시각 열이 없어서 상태·점수·코트만 가볍게 받아 비교
  // 팀 이름 변경처럼 위 값에 안 잡히는 변경에 대비해 2분마다 한 번은 전체를 받는다.
  const sigRef = useRef('')
  const lastFullRef = useRef(0)
  const checkAndLoad = useCallback(async () => {
    if (document.visibilityState !== 'visible') return
    if (Date.now() - lastFullRef.current > FULL_RELOAD_MS) { await loadData(); return }
    const [m, t] = await Promise.all([
      supabase.from('matches').select('updated_at', { count: 'exact' })
        .eq('event_id', eventId).not('court', 'is', null)
        .order('updated_at', { ascending: false }).limit(1),
      supabase.from('ties')
        .select('id, status, court_number, court_order, tie_order, club_a_id, club_b_id, club_a_rubbers_won, club_b_rubbers_won, winning_club_id, ended_at')
        .eq('event_id', eventId).not('court_number', 'is', null).order('id'),
    ])
    if (m.error || t.error) { await loadData(); return }   // 확인이 실패하면 예전처럼 전체를 받는다
    const sig = `${m.count}|${(m.data?.[0] as any)?.updated_at ?? ''}|${JSON.stringify(t.data ?? [])}`
    if (sig !== sigRef.current) {
      sigRef.current = sig
      await loadData()
    } else {
      setLastUpdate(new Date())
    }
  }, [eventId, loadData])

  useEffect(() => {
    loadData()
    const i = setInterval(checkAndLoad, 15000)
    return () => clearInterval(i)
  }, [loadData, checkAndLoad])
  useRefreshOnWake(loadData)

  // ✅ 오늘 기준 자동 선택 (없으면 가장 가까운 날짜)
  useEffect(() => {
    const dates = [...new Set(Object.values(divMatchDates))].sort()
    if (dates.length > 1 && dateFilter === 'ALL' && !initialDate) {
      const today = new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().split('T')[0]   // 한국 시간 (UTC 면 아침 9시 전엔 어제)
      const picked = dates.includes(today)
        ? today
        : dates.reduce((best, cur) => {
            const bd = Math.abs(new Date(best).getTime() - new Date(today).getTime())
            const cd = Math.abs(new Date(cur).getTime() - new Date(today).getTime())
            return cd < bd ? cur : best
          }, dates[0])
      setDateFilter(picked)
    }
  }, [divMatchDates])

  // 외부 클릭 시 드롭다운 닫기
  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (inputRef.current?.contains(e.target as Node)) return
      if (suggRef.current?.contains(e.target as Node)) return
      setShowSugg(false)
    }
    document.addEventListener('mousedown', handleClick)
    return () => document.removeEventListener('mousedown', handleClick)
  }, [])

  // ✅ 날짜 필터 — match_date가 설정된 부서만 날짜로 거름.
  //    match_date가 없는 부서의 경기는 항상 표시 (날짜 미지정 = 모든 날짜).
  const dateFilteredMatches = React.useMemo(() => {
    if (dateFilter === 'ALL') return matches
    const sameDateDivs = new Set(
      Object.entries(divMatchDates).filter(([, d]) => d === dateFilter).map(([id]) => id)
    )
    return matches.filter(m => {
      if (!m.division_id) return true
      if (!divMatchDates[m.division_id]) return true   // 날짜 미지정 부서 → 항상 표시
      return sameDateDivs.has(m.division_id)
    })
  }, [matches, dateFilter, divMatchDates])

  const byCourt = new Map<string, CourtMatch[]>()
  for (const m of dateFilteredMatches) {
    if (!byCourt.has(m.court)) byCourt.set(m.court, [])
    byCourt.get(m.court)!.push(m)
  }
  const allCourts = Array.from(byCourt.keys()).sort((a, b) => {
    const na = parseInt(a.replace(/\D/g, '')) || 0
    const nb = parseInt(b.replace(/\D/g, '')) || 0
    return na - nb
  })
  const getVenueName = (court: string) => court.includes('-') ? court.split('-').slice(0, -1).join('-') : court
  const allVenues = [...new Set(allCourts.map(getVenueName))].sort()
  const courts = venueFilter === 'ALL' ? allCourts : allCourts.filter(c => getVenueName(c) === venueFilter)

  // 전체 팀명 목록
  const allTeams = Array.from(new Set(
    matches.flatMap(m => [m.team_a_name, m.team_b_name]).filter(n => n && n !== 'TBD')
  )).sort()

  function handleQuery(v: string) {
    setQuery(v); setSearchName(null)
    if (!v.trim()) { setSugg([]); setShowSugg(false); return }
    const filtered = allTeams.filter(t => t.toLowerCase().includes(v.toLowerCase()))
    setSugg(filtered.slice(0, 6)); setShowSugg(filtered.length > 0)
  }

  function doSearch(name?: string) {
    const target = (name ?? query).trim()
    setQuery(target); setSugg([]); setShowSugg(false)
    setSearchName(target || null)
  }

  // 검색한 팀의 위치 — 화면이 새로고침될 때마다 다시 계산 (예전엔 검색한 순간의 순서를 그대로 들고 있었음)
  //   · 끝난 경기는 빼고 셈: 지금 경기 = 1번째, 그다음 = 2번째 … (예전엔 끝난 경기까지 세서 계속 '9번째')
  //   · 그 팀 경기가 여러 개면 아직 안 끝난 경기 중 가장 빠른 것 (모두 끝났으면 '경기 완료')
  const searchResult = searchName ? (() => {
    const t = searchName.toLowerCase()
    const hit = (m: CourtMatch) => m.team_a_name.toLowerCase().includes(t) || m.team_b_name.toLowerCase().includes(t)
    let best: { court: string; ahead: number; isLive: boolean } | null = null
    let doneCourt = ''
    for (const [court, cms] of byCourt) {
      const sorted = [...cms].sort((a, b) => (a.court_order || 0) - (b.court_order || 0))
      const open = sorted.filter(m => m.status !== 'FINISHED')
      const live = open.find(m => m.status === 'IN_PROGRESS')
      // 지금 경기(진행 중 → 없으면 첫 대기)를 맨 앞으로, 나머지는 순서대로
      const queue = live ? [live, ...open.filter(m => m !== live)] : open
      const i = queue.findIndex(hit)
      if (i >= 0) {
        const cand = { court, ahead: i, isLive: queue[i].status === 'IN_PROGRESS' }
        if (!best || cand.isLive || (!best.isLive && cand.ahead < best.ahead)) best = cand
      } else if (!doneCourt && sorted.some(hit)) {
        doneCourt = court
      }
    }
    if (best) return { name: searchName, court: best.court, ahead: best.ahead, isLive: best.isLive, allDone: false }
    if (doneCourt) return { name: searchName, court: doneCourt, ahead: -1, isLive: false, allDone: true }
    return { name: searchName, court: '', ahead: -1, isLive: false, allDone: false }
  })() : null

  // 검색한 팀의 대기 상태
  const searchInfo = searchResult?.court ? (() => {
    const { ahead, isLive, allDone } = searchResult
    let posLabel = ''
    let urgency  = 0
    if (allDone) {
      posLabel = '경기 완료'; urgency = 0
    } else if (isLive) {
      posLabel = '현재 경기 중'; urgency = 2
    } else if (ahead === 0) {
      posLabel = '지금 내 차례'; urgency = 2
    } else {
      posLabel = `${ahead + 1}번째 경기 · 앞에 ${ahead}경기`; urgency = ahead === 1 ? 1 : 0
    }
    return { isLive, allDone, urgency, posLabel }
  })() : null

  if (loading) return <p className="text-center py-10 text-faint">불러오는 중...</p>
  if (!courts.length) return <p className="text-center py-10 text-faint">아직 코트 배정이 없습니다.</p>

  return (
    <div className="space-y-3 text-body">
      {/* 헤더 */}
      <div className="flex items-center justify-between flex-wrap gap-2 px-1">
        <h3 className="font-extrabold text-[19px] tracking-tight text-ink">코트 현황</h3>
        <div className="flex items-center gap-2">
          <span className="tnum text-[13px] text-faint">{lastUpdate.toLocaleTimeString('ko-KR')} 업데이트</span>
          <button onClick={loadData} className="press inline-flex items-center gap-1 min-h-[36px] px-3 bg-white rounded-full text-[13px] font-bold text-sub">
            <Icon name="refresh" size={14} />새로고침
          </button>
        </div>
      </div>

      {/* 날짜 탭 */}
      {Object.keys(divMatchDates).length > 0 && (() => {
        const uniqueDates = [...new Set(Object.values(divMatchDates))].sort()
        if (uniqueDates.length < 2) return null
        return (
          <div className="bg-white rounded-[18px] px-3.5 py-3">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="inline-flex items-center gap-1 text-[13px] text-sub font-bold whitespace-nowrap"><Icon name="calendar" size={15} />날짜</span>
              {uniqueDates.map(date => {
                const label = new Date(date).toLocaleDateString('ko-KR', { month: 'numeric', day: 'numeric', weekday: 'short' })
                const divsOnDate = Object.entries(divMatchDates)
                  .filter(([, d]) => d === date).map(([id]) => id)
                return (
                  <button key={date} onClick={() => { setDateFilter(date); setVenueFilter('ALL') }} aria-pressed={dateFilter === date}
                    className={`${FILTER_CHIP} ${dateFilter === date ? FILTER_ON : FILTER_OFF}`}>
                    {label} <span className="opacity-70 font-semibold">({divsOnDate.length}부문)</span>
                  </button>
                )
              })}
            </div>
          </div>
        )
      })()}

      {/* 장소 선택 탭 */}
      {allVenues.length > 1 && (
        <div className="bg-white rounded-[18px] px-3.5 py-3">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="inline-flex items-center gap-1 text-[13px] text-sub font-bold whitespace-nowrap"><Icon name="pin" size={15} />장소</span>
            <button onClick={() => setVenueFilter('ALL')} aria-pressed={venueFilter === 'ALL'}
              className={`${FILTER_CHIP} ${venueFilter === 'ALL' ? FILTER_ON : FILTER_OFF}`}>
              전체
            </button>
            {allVenues.map(venue => (
              <button key={venue} onClick={() => setVenueFilter(venue)} aria-pressed={venueFilter === venue}
                className={`${FILTER_CHIP} ${venueFilter === venue ? FILTER_ON : FILTER_OFF}`}>
                {venue}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* 이름 검색 */}
      <div className="bg-white rounded-[18px] p-3.5">
        <div className="text-[13.5px] font-bold text-sub mb-2 px-0.5">팀명으로 내 코트 찾기</div>
        <div className="relative">
          <div className="flex gap-2">
            <div className="relative flex-1 min-w-0">
              <input ref={inputRef} type="text" value={query}
                onChange={e => handleQuery(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') doSearch(); if (e.key === 'Escape') setShowSugg(false) }}
                onFocus={() => suggestions.length > 0 && setShowSugg(true)}
                placeholder="팀명 입력 (예: 한라산, 탐라)"
                className="w-full min-h-[46px] border-[1.5px] border-line rounded-[14px] px-3.5 text-base text-body placeholder:text-faint focus:outline-none focus:border-ink2" />
              {showSugg && suggestions.length > 0 && (
                <div ref={suggRef} className="absolute top-full left-0 right-0 bg-white border border-line rounded-[14px] shadow-lg z-20 mt-1 overflow-hidden">
                  {suggestions.map(t => (
                    <button key={t} onClick={() => doSearch(t)}
                      className="w-full px-4 py-3 text-left text-[15px] hover:bg-soft border-b border-line last:border-0 transition-colors">
                      {t}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <button onClick={() => doSearch()} className="press shrink-0 px-4 min-h-[46px] bg-ink text-white rounded-[14px] text-[15px] font-bold">검색</button>
            {query && (
              <button onClick={() => { setQuery(''); setSugg([]); setSearchName(null); setShowSugg(false) }} aria-label="검색 지우기"
                className="shrink-0 w-[46px] min-h-[46px] flex items-center justify-center border-[1.5px] border-line rounded-[14px] text-faint">
                <Icon name="close" size={16} />
              </button>
            )}
          </div>
        </div>

        {/* 검색 결과 요약 */}
        {searchResult && (
          <div className={`mt-3 px-3.5 py-3 rounded-[14px] text-[15px] font-medium ${searchResult.court ? 'bg-soft2 text-body' : 'bg-liveSoft text-[#8f2419]'}`}>
            {searchResult.court ? (
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div className="flex items-center flex-wrap gap-x-1.5">
                  <span className="font-bold">{searchResult.name}</span>
                  <Icon name="chevron" size={14} className="text-faint" />
                  <span className="inline-flex items-center gap-1 font-black text-ink text-[17px]"><Icon name="pin" size={16} />{searchResult.court}</span>
                  {searchInfo && (
                    <span className="text-sub text-[13px]">({searchInfo.posLabel})</span>
                  )}
                </div>
                {searchInfo && (
                  <span className={`px-3 py-1 rounded-full text-[13px] font-extrabold ${
                    searchInfo.urgency === 2 ? 'bg-live text-white' :
                    searchInfo.urgency === 1 ? 'bg-waitSoft text-wait' :
                                               'bg-white text-ink'
                  }`}>
                    {searchInfo.allDone
                      ? '경기 완료'
                      : searchInfo.isLive
                      ? '지금 경기 중!'
                      : searchInfo.urgency === 2
                        ? '지금 내 차례!'
                        : `${searchInfo.posLabel} 대기 중`}
                  </span>
                )}
              </div>
            ) : (
              <span>"{searchResult.name}" 팀의 배정된 경기가 없습니다.</span>
            )}
          </div>
        )}
      </div>

      {/* 코트 그리드 */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5">
        {courts.map(court => {
          const cm      = (byCourt.get(court) || []).sort((a, b) => (a.court_order || 0) - (b.court_order || 0))
          const ci      = cm.findIndex(m => m.status === 'IN_PROGRESS')
          const pi      = cm.findIndex(m => m.status === 'PENDING')
          const ai      = ci >= 0 ? ci : pi
          const fc      = cm.filter(m => m.status === 'FINISHED').length
          const tc      = cm.length
          const cur     = ai >= 0 ? cm[ai] : null
          const w1      = ai >= 0 && ai + 1 < cm.length ? cm[ai + 1] : null
          const w2      = ai >= 0 && ai + 2 < cm.length ? cm[ai + 2] : null
          const allDone = fc === tc
          const isSearchCourt = searchResult?.court === court
          // 이 코트에서 아직 아무 경기도 시작/종료되지 않았으면 당일 첫 경기 시작 시각 표시
          const notStarted = tc > 0 && ci < 0 && fc === 0
          const startAt = notStarted ? (firstStart.byVenue[getVenueName(court)] || firstStart.event) : ''

          return (
            <div key={court} className={`bg-white rounded-[20px] overflow-hidden transition-all ${isSearchCourt ? 'ring-[3px] ring-ball shadow-lg' : ''}`}>
              <div className={`px-4 py-2.5 font-extrabold text-[16px] flex items-center justify-between ${allDone ? 'bg-faint text-white' : 'bg-ink text-white'}`}>
                <div className="flex items-center gap-2 min-w-0">
                  <span className="truncate">{court}</span>
                  {ci >= 0 && !allDone && (
                    <span className="inline-flex items-center gap-1 text-[12px] font-extrabold bg-white text-live px-2 py-0.5 rounded-full">
                      <span className="w-1.5 h-1.5 rounded-full bg-live animate-pulse" />진행 중
                    </span>
                  )}
                  {isSearchCourt && <span className="text-[12px] font-extrabold bg-ball text-ink px-2 py-0.5 rounded-full">검색</span>}
                </div>
                <span className="tnum shrink-0 text-white/75 text-[13px] font-semibold">{fc}/{tc} 완료</span>
              </div>
              <div className="p-3 space-y-2">
                {allDone ? (
                  <div className="flex flex-col items-center gap-1.5 py-4 text-faint"><Icon name="check" size={24} /><div className="text-[15px] font-semibold">모든 경기 완료</div></div>
                ) : (<>
                  {cur && (
                    <CourtSlot label={startAt ? `첫 경기 · ${startAt} 시작 예정` : '현재 경기'} tone={startAt ? 'first' : 'live'} match={deco(cur)}
                      highlight={isSearchCourt && (cur.team_a_name.toLowerCase().includes((searchResult?.name||'').toLowerCase()) || cur.team_b_name.toLowerCase().includes((searchResult?.name||'').toLowerCase()))} />
                  )}
                  {w1 && (
                    <CourtSlot label="다음 대기" tone="next" match={deco(w1)}
                      highlight={isSearchCourt && (w1.team_a_name.toLowerCase().includes((searchResult?.name||'').toLowerCase()) || w1.team_b_name.toLowerCase().includes((searchResult?.name||'').toLowerCase()))} />
                  )}
                  {w2 && (
                    <CourtSlot label="대기 2" tone="later" match={deco(w2)}
                      highlight={isSearchCourt && (w2.team_a_name.toLowerCase().includes((searchResult?.name||'').toLowerCase()) || w2.team_b_name.toLowerCase().includes((searchResult?.name||'').toLowerCase()))} />
                  )}
                  {ai >= 0 && ai + 3 < cm.length && (
                    <RemainingMatches
                      matches={cm.slice(ai + 3).filter(m => m.status !== 'FINISHED').map(deco)}
                      searchName={isSearchCourt ? searchResult?.name : undefined} />
                  )}
                </>)}
                {fc > 0 && <FinishedMatches matches={cm.filter(m => m.status === 'FINISHED')} />}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

// 코트 카드 안의 경기 한 칸 — 현재(빨강) · 다음 대기(주황) · 대기 2(녹색) 구분은 색 점 + 바탕색으로
const SLOT_TONE = {
  live:  { box: 'bg-liveSoft', label: 'text-[#8f2419]', dot: 'bg-live animate-pulse' },
  first: { box: 'bg-liveSoft', label: 'text-[#8f2419]', dot: '' },
  next:  { box: 'bg-waitSoft', label: 'text-wait',      dot: 'bg-wait' },
  later: { box: 'bg-soft2',    label: 'text-ink',       dot: 'bg-accent' },
} as const

const META_TAG = 'text-[12px] font-bold px-1.5 py-0.5 rounded-md'

function TeamLine({ name }: { name: string }) {
  if (name.includes('/')) {
    return (
      <div className="flex items-center gap-1 min-w-0">
        <span className="font-bold text-[15.5px] truncate flex-1 min-w-0">{name.split('/')[0].trim()}</span>
        <span className="text-faint text-xs flex-shrink-0">/</span>
        <span className="font-bold text-[15.5px] truncate flex-1 min-w-0">{name.split('/').slice(1).join('/').trim()}</span>
      </div>
    )
  }
  return <div className="font-bold text-[15.5px] truncate">{name}</div>
}

function CourtSlot({ label, tone, match, highlight }: { label: string; tone: keyof typeof SLOT_TONE; match: CourtMatch; highlight?: boolean }) {
  const isTeam = match.is_team_tie
  const rLabel = roundLabel(match.round)
  const roundText = match.group_label ? `${rLabel} ${match.group_label}` : rLabel
  const t = SLOT_TONE[tone]
  return (
    <div className={`rounded-[14px] px-3 py-2.5 text-body ${t.box} ${highlight ? 'ring-[3px] ring-ball' : ''}`}>
      <div className="flex items-center justify-between mb-1.5 gap-1">
        <span className={`inline-flex items-center gap-1.5 text-[13px] font-extrabold ${t.label}`}>
          {tone === 'first' ? <Icon name="clock" size={14} /> : <span className={`w-2 h-2 rounded-full ${t.dot}`} />}
          {label}
        </span>
        <div className="flex items-center gap-1 flex-shrink-0">
          {isTeam && <span className={`${META_TAG} bg-ink text-white`}>단체</span>}
          <span className={`${META_TAG} bg-white/80 text-sub`}>{match.division_name}</span>
          <span className={`${META_TAG} bg-white/80 text-sub`}>{roundText}</span>
        </div>
      </div>
      <div className="flex items-center gap-2">
        <div className="flex-1 min-w-0">
          <TeamLine name={match.team_a_name || 'TBD'} />
          <div className="text-[13px] text-faint">vs</div>
          <TeamLine name={match.team_b_name || 'TBD'} />
        </div>
        {match.score && (
          <div className="tnum text-right flex-shrink-0 text-lg font-black text-ink">
            {match.score}
          </div>
        )}
      </div>
    </div>
  )
}

function RemainingMatches({ matches, searchName }: { matches: CourtMatch[]; searchName?: string }) {
  const [open, setOpen] = useState(false)
  if (!matches.length) return null
  return (
    <div>
      <button onClick={() => setOpen(!open)} aria-expanded={open} className="flex items-center gap-1 min-h-[36px] text-[13.5px] font-bold text-sub w-full text-left">
        <Icon name={open ? 'chevronDown' : 'chevron'} size={14} />이후 대기 {matches.length}경기
      </button>
      {open && (
        <div className="space-y-0.5 ml-1">
          {matches.map(m => {
            const isHit = searchName && (
              m.team_a_name.toLowerCase().includes(searchName.toLowerCase()) ||
              m.team_b_name.toLowerCase().includes(searchName.toLowerCase())
            )
            const rl = roundLabel(m.round)
            const rt = m.group_label ? `${rl} ${m.group_label}` : rl
            return (
              <div key={m.id} className={`text-[13.5px] leading-relaxed py-1.5 border-b border-line last:border-0 ${isHit ? 'font-bold text-ink bg-ball/40 px-1.5 rounded-md' : ''}`}>
                <span className="tnum text-faint">{m.is_team_tie ? m.match_num : m.court_order}</span>{' '}
                {m.is_team_tie && <span className={`${META_TAG} mr-1 bg-ink text-white`}>단체</span>}
                <span className={`${META_TAG} mr-1 bg-page text-sub`}>{m.division_name}</span>
                <span className={`${META_TAG} mr-1 bg-page text-sub`}>{rt}</span>
                <span>{m.team_a_name}</span><span className="text-faint"> vs </span><span>{m.team_b_name}</span>
                {isHit && <span className="ml-1 text-accent">검색한 팀</span>}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

function FinishedMatches({ matches }: { matches: CourtMatch[] }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="border-t border-line pt-1 mt-2">
      <button onClick={() => setOpen(!open)} aria-expanded={open} className="flex items-center gap-1 min-h-[36px] text-[13.5px] font-bold text-faint w-full text-left">
        <Icon name={open ? 'chevronDown' : 'chevron'} size={14} />완료 {matches.length}경기
      </button>
      {open && (
        <div className="space-y-0.5 ml-1">
          {matches.map(m => {
            const rl = roundLabel(m.round)
            const rt = m.group_label ? `${rl} ${m.group_label}` : rl
            return (
              <div key={m.id} className="text-[13.5px] leading-relaxed py-1.5 text-sub border-b border-line last:border-0">
                <span className="tnum text-faint">{m.is_team_tie ? m.match_num : m.court_order}</span>{' '}
                {m.is_team_tie && <span className={`${META_TAG} mr-1 bg-ink text-white`}>단체</span>}
                <span className={`${META_TAG} mr-1 bg-page text-sub`}>{m.division_name}</span>
                <span className={`${META_TAG} mr-1 bg-page text-sub`}>{rt}</span>
                <span>{m.team_a_name} vs {m.team_b_name}</span>
                {m.score && <span className="tnum font-extrabold ml-1 text-ink">{m.score}</span>}
                {m.ended_at && <span className="tnum ml-1.5 text-faint">종료 {new Date(m.ended_at).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Seoul' })}</span>}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}


