'use client'
import { useState, useEffect, useCallback } from 'react'
import { ifVisible } from '@/lib/polling'
import { useRouter } from 'next/navigation'
import { supabase } from '@/lib/supabase'
import { fetchPendingByeIds, groupPlaceholders, isPendingByeTie } from '@/lib/tournament'
import { findCourtConflicts, busyElsewhere, describeConflicts, type PlayerConflict } from '@/lib/player-conflicts'
import AdminBracketView from '@/components/AdminBracketView'
import VenueTieScoreSheet from '@/components/VenueTieScoreSheet'
import { useRefreshOnWake } from '@/hooks/useRefreshOnWake'
import { planLiveMove } from '@/lib/court-move'
import { normSearch, hitSearch, HIT_CLASS } from '@/lib/name-search'
import PlaceMatchSheet, { type PlaceQueueItem } from '@/components/PlaceMatchSheet'

// ──────────────────────────────────────────────────────────
// 현장관리 (경기장 PIN): 코트·대진표 조회 + 시작 + 점수입력 (끝난 경기 정정 불가, 단체전 복식 포함 — 031)
// 마스터 PIN 으로 연 경우(session.is_admin): + 코트 배정/재배정/자동배정 + 끝난 경기 정정
// (어느 쪽이든 자기 경기장 코트에 한해서만 배정 가능, 서버에서도 확인 — 030)
// ──────────────────────────────────────────────────────────

interface VenueMatch {
  id: string; match_num: string; stage: string; round: string
  court: string | null; court_order: number | null
  status: string; score: string | null; locked_by_participant: boolean
  team_a_name: string; team_b_name: string; team_a_id: string; team_b_id: string
  winner_team_id: string | null; division_name: string; division_id: string
  group_id?: string | null; group_label?: string | null
  is_team_tie?: boolean
  // 단체전 오더 제출 여부 (ties 직접 조회, 보기 전용)
  lineup_a?: boolean; lineup_b?: boolean; lineup_revealed?: boolean
}

// 자동 배정 미리보기: 묶음(조 하나 또는 본선 경기 하나) 단위로 코트를 정하고, 확정할 때 저장
interface VenuePlanBundle { key: string; title: string; court: string; note?: string; items: VenueMatch[] }
interface VenuePlan {
  bundles: VenuePlanBundle[]
  before: Record<string, number>   // 코트별 기존 대기 수
  hasFinals: boolean; usedHome: boolean
}

// 정렬된 조 경기에서, 같은 팀이 연달아 나오지 않게 다음 경기를 고름 (대시보드 sortGroupMatches 와 동일)
function sortGroupMatches(list: VenueMatch[]): VenueMatch[] {
  const rem = [...list], sorted: VenueMatch[] = []
  while (rem.length > 0) {
    const prev = sorted[sorted.length - 1]
    const idx = prev ? rem.findIndex(m =>
      m.team_a_id !== prev.team_a_id && m.team_a_id !== prev.team_b_id &&
      m.team_b_id !== prev.team_a_id && m.team_b_id !== prev.team_b_id) : 0
    sorted.push(rem.splice(idx >= 0 ? idx : 0, 1)[0])
  }
  return sorted
}

// round 값 → 짧은 한국어 라벨 (대시보드와 동일)
function roundLabelKR(round: string): string {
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

export default function VenueManagePage() {
  const router = useRouter()
  const [session, setSession]       = useState<any>(null)
  const [matches, setMatches]       = useState<VenueMatch[]>([])
  const [loading, setLoading]       = useState(true)
  const [msg, setMsg]               = useState('')
  const [lastUpdate, setLastUpdate] = useState<Date>(new Date())
  const [filterDiv, setFilterDiv]   = useState('ALL')

  const [editMatch, setEditMatch]   = useState<VenueMatch | null>(null)
  const [editScore, setEditScore]   = useState('')
  const [editWinner, setEditWinner] = useState<'A' | 'B' | ''>('')
  const [submitting, setSubmitting] = useState(false)
  const [tieScore, setTieScore]     = useState<VenueMatch | null>(null)   // 단체전 복식 점수 시트

  // ── 코트 배정 ──
  const [allVenueCourtNames, setAllVenueCourtNames] = useState<string[]>([])
  const [assigning, setAssigning] = useState(false)
  const [assignMsg, setAssignMsg] = useState('')
  // 코트·순서 지정 창 (개인전 경기, 마스터 PIN)
  const [placeItem, setPlaceItem] = useState<VenueMatch | null>(null)
  const [placeBusy, setPlaceBusy] = useState(false)
  const [placeErr, setPlaceErr]   = useState('')
  const [plan, setPlan]           = useState<VenuePlan | null>(null)
  const [preferHome, setPreferHome] = useState(true)   // 본선: 그 부서 예선 코트 우선
  const [filterRound, setFilterRound] = useState<string>('ALL')

  // ── 날짜 필터 (division.match_date 기반) ──
  const [divMatchDates, setDivMatchDates] = useState<Record<string, string>>({}) // division_id → YYYY-MM-DD
  const [dateFilter, setDateFilter] = useState<string>('ALL')

  // ── group_id → group_label 매핑 (배지 표시용) ──
  const [groupLabels, setGroupLabels] = useState<Record<string, string>>({})

  // ── 화면: 코트 / 대진표 ──
  const [view, setView] = useState<'courts' | 'bracket'>('courts')
  const [nameQuery, setNameQuery] = useState('')   // 코트 화면 이름 검색

  // ── 세션 로드
  useEffect(() => {
    const raw = sessionStorage.getItem('venue_session')
    if (!raw) { router.push('/venue'); return }
    const s = JSON.parse(raw)
    setSession(s)
    // 전체 경기장의 코트 이름 배열 (단체전 court_number 글로벌 인덱스 계산용)
    // ✅ dashboard/courts와 동일한 fallback 순서: short_name || name (리터럴 '코트'는 최후)
    if (s?.event_id) {
      supabase.from('venues')
        .select('name, short_name, courts, court_count')
        .eq('event_id', s.event_id)
        .order('created_at')
        .then(({ data }) => {
          const names: string[] = (data || []).flatMap((v: any) => {
            const sn = (v.short_name?.trim() || v.name?.trim() || '코트')
            const count = v.court_count || v.courts?.length || 0
            return Array.from({ length: count }, (_, i) => `${sn}-${i + 1}`)
          })
          setAllVenueCourtNames(names)
        })

      // 부서별 match_date 로드 (날짜 필터용)
      supabase.from('divisions')
        .select('id, match_date, name').eq('event_id', s.event_id)
        .then(({ data }) => {
          const map: Record<string, string> = {}
          for (const d of (data || []) as any[]) {
            if (d.match_date) map[d.id] = d.match_date
          }
          setDivMatchDates(map)
        })

      // 조 라벨 로드 (배지 표시용)
      supabase.from('groups')
        .select('id, group_label').eq('event_id', s.event_id)
        .then(({ data }) => {
          const map: Record<string, string> = {}
          for (const g of (data || []) as any[]) {
            if (g.group_label) map[g.id] = g.group_label
          }
          setGroupLabels(map)
        })
    }
  }, [router])

  // 오늘 날짜 자동 선택 (매치 데이트 변경 시)
  useEffect(() => {
    const values = Object.values(divMatchDates)
    if (values.length === 0) return
    const dates = [...new Set(values)].sort()
    if (dateFilter === 'ALL') {
      const today = new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().split('T')[0]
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

  // 단체전 상태 → 개인전 상태 규칙 (UI 필터가 UPPERCASE 기준이라 통일)
  //   pending, lineup_phase, lineup_ready → PENDING
  //   in_progress                         → IN_PROGRESS
  //   completed, bye                      → FINISHED
  function normalizeStatus(s: string | null | undefined): string {
    const v = (s || '').toLowerCase()
    if (v === 'in_progress') return 'IN_PROGRESS'
    if (v === 'completed' || v === 'bye') return 'FINISHED'
    if (v === 'pending' || v === 'lineup_phase' || v === 'lineup_ready') return 'PENDING'
    // 이미 대문자거나 정의되지 않은 값은 그대로 (FINISHED, IN_PROGRESS, PENDING 등)
    return s ? s.toUpperCase() : 'PENDING'
  }

  // ── 데이터 로드 (15초 폴링) ── [FIX V1] finally로 setLoading 보장
  const loadData = useCallback(async () => {
    if (!session) return
    try {
      const [{ data, error }, byeIds, { data: tieRows }] = await Promise.all([
        supabase.rpc('rpc_venue_list_matches', { p_token: session.token }),
        fetchPendingByeIds(session.event_id),   // 본선 TBD 부전승 자리 — 코트 필요 없음
        // RPC 는 대전 순서를 100 + 대전번호 로 보내서 코트 순서(court_order)와 다름 (토너먼트 대전은 전부 100 → 맨 앞)
        // → 마스터·대시보드가 정한 실제 court_order 로 바꿔 씀
        supabase.from('ties').select('id, court_order, round, status, is_bye, club_a_id, club_b_id, qualifier_label_a, qualifier_label_b, club_a_lineup_submitted, club_b_lineup_submitted, lineup_revealed').eq('event_id', session.event_id),
      ])
      if (error) {
        // 인터넷 끊김(폰 화면을 켠 직후 등)은 서버 오류 코드가 없음 → 로그아웃하지 않고 이전 화면 유지, 다음 새로고침에 다시 시도
        if (!error.code) return
        sessionStorage.removeItem('venue_session')
        router.push(session.is_admin ? '/admin-pin' : '/venue')
        return
      }
      const individual: VenueMatch[] = (data.matches || []).filter((m: any) => !byeIds.has(m.id)).map((m: any) => ({
        ...m, is_team_tie: false,
        status: normalizeStatus(m.status),
        group_label: m.group_id ? (groupLabels[m.group_id] || null) : null,
      }))
      const tieOrder = new Map(((tieRows || []) as { id: string; court_order: number | null }[]).map(r => [r.id, r.court_order]))
      const tieRow = new Map(((tieRows || []) as any[]).map(r => [r.id, r]))
      // 단체전 본선 부전승 자리 — 코트 필요 없음
      const tieByeIds = new Set(((tieRows || []) as any[]).filter(isPendingByeTie).map(r => r.id))
      const ties: VenueMatch[] = (data.ties || []).filter((t: any) => !tieByeIds.has(t.id)).map((t: any) => ({
        ...t, is_team_tie: true,
        court_order: tieOrder.get(t.id) ?? t.court_order,
        lineup_a: !!tieRow.get(t.id)?.club_a_lineup_submitted,
        lineup_b: !!tieRow.get(t.id)?.club_b_lineup_submitted,
        lineup_revealed: !!tieRow.get(t.id)?.lineup_revealed,
        status: normalizeStatus(t.status),
        group_label: t.group_id ? (groupLabels[t.group_id] || null) : null,
      }))
      // 단체전 3팀 조: 첫 대전 전엔 남은 두 대전을 (앞 경기 승자)/(앞 경기 패자) vs 3번 으로 표시 (036)
      const tph = groupPlaceholders(ties.filter(t => t.group_id) as any)
      const tiesShown = ties.map(t => tph[t.id] ? { ...t, team_a_name: tph[t.id].a ?? t.team_a_name, team_b_name: tph[t.id].b ?? t.team_b_name } : t)
      setMatches([...individual, ...tiesShown])
      setLastUpdate(new Date())
    } catch {
      // 불러오기 실패 → 이전 화면 유지 (다음 새로고침에 다시 시도)
    } finally {
      setLoading(false)
    }
  }, [session, router, groupLabels])

  useEffect(() => { loadData() }, [loadData])
  // 폰 화면을 껐다 켜면 바로 다시 불러오기
  useRefreshOnWake(loadData)
  // 필터가 바뀌면 이전 미리보기는 버림
  useEffect(() => { setPlan(null) }, [filterDiv, filterRound, dateFilter])
  // 미리보기 시트가 열려 있는 동안 뒤 화면 스크롤 막기 (모바일)
  useEffect(() => {
    if (!plan) return
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = prev }
  }, [!!plan])
  useEffect(() => {
    if (!session) return
    const interval = setInterval(ifVisible(loadData), 15000)
    return () => clearInterval(interval)
  }, [session, loadData])

  // ── 날짜 필터 적용: match_date가 설정된 부서만 날짜로 거름.
  //    match_date가 없는 부서의 경기는 항상 표시 (날짜 미지정 = 모든 날짜).
  const dateFilteredMatches = (() => {
    if (dateFilter === 'ALL') return matches
    const sameDateDivs = new Set(
      Object.entries(divMatchDates).filter(([, d]) => d === dateFilter).map(([id]) => id)
    )
    return matches.filter(m => {
      if (!m.division_id) return true
      if (!divMatchDates[m.division_id]) return true   // 날짜 미지정 부서 → 항상 표시
      return sameDateDivs.has(m.division_id)
    })
  })()

  // ── 파생 데이터 (날짜 필터 적용된 matches 기준)
  const divisionNames = Array.from(new Set(dateFilteredMatches.map(m => m.division_name).filter(Boolean)))

  // 코트 목록: session.courts 기준, 실제 배정된 court로 보완 (날짜 필터 적용)
  const sessionCourts: string[] = session?.courts || []
  const isAdmin = !!session?.is_admin   // 마스터 PIN 으로 연 코트 관리
  const assignedCourtSet = new Set(dateFilteredMatches.map(m => m.court).filter(Boolean) as string[])
  const allCourtKeys = [
    ...sessionCourts,
    ...[...assignedCourtSet].filter(c => !sessionCourts.includes(c)),
  ]

  // 코트별 경기 맵 (날짜 필터 기준)
  const byCourt = new Map<string, VenueMatch[]>()
  for (const c of allCourtKeys) byCourt.set(c, [])
  for (const m of dateFilteredMatches) {
    if (m.court) {
      if (!byCourt.has(m.court)) byCourt.set(m.court, [])
      byCourt.get(m.court)!.push(m)
    }
  }

  // ── 이름 검색: 선수·팀·클럽 이름이 들어간 경기와 그 코트·순서 (날짜 필터 기준)
  const nameQ = normSearch(nameQuery)
  const isNameHit = (m: VenueMatch) => hitSearch(m.team_a_name, nameQ) || hitSearch(m.team_b_name, nameQ)
  const nameHits = !nameQ ? [] : dateFilteredMatches.filter(isNameHit).map(m => {
    // 같은 코트에서 이 경기보다 앞선, 아직 안 끝난 경기 수
    const ahead = m.court && m.status === 'PENDING'
      ? (byCourt.get(m.court) || []).filter(o =>
          o.id !== m.id && o.status !== 'FINISHED' && (o.court_order || 0) < (m.court_order || 0)).length
      : 0
    const rank = m.status === 'IN_PROGRESS' ? 0 : m.status === 'FINISHED' ? 3 : m.court ? 1 : 2
    return { m, ahead, rank }
  }).sort((a, b) => a.rank - b.rank || a.ahead - b.ahead || (a.m.court_order || 0) - (b.m.court_order || 0))

  // 코트별 "지금 경기"에 같은 선수가 두 코트 이상 걸린 경우
  const courtConflicts = findCourtConflicts(dateFilteredMatches)

  // [FIX V2] 미배정 배너 (날짜 필터 + 부서 필터)
  const allUnassigned = dateFilteredMatches.filter(m => !m.court && m.status !== 'FINISHED')
  const filteredUnassignedByDiv = filterDiv === 'ALL'
    ? allUnassigned
    : allUnassigned.filter(m => m.division_name === filterDiv)

  // 라운드 정규화 (개인전·단체전 다양한 표기 통일)
  function roundCategory(round: string | null | undefined): string {
    if (!round) return '기타'
    const raw = String(round)
    const lower = raw.toLowerCase()
    if (lower === 'group' || lower === 'full_league' || raw === 'GROUP') return '예선'
    if (raw === '128강' || lower === 'r128') return '128강'
    if (raw === '64강'  || lower === 'r64')  return '64강'
    if (raw === '32강'  || lower === 'r32'   || lower === 'round_of_32') return '32강'
    if (raw === '16강'  || lower === 'r16'   || lower === 'round_of_16') return '16강'
    if (raw === '8강'   || lower === 'qf'    || lower === 'quarter')     return '8강'
    if (raw === '4강'   || lower === 'sf'    || lower === 'semi')        return '4강'
    if (raw === '결승'  || lower === 'f'     || lower === 'final')       return '결승'
    return raw
  }

  const ROUND_ORDER_LABEL = ['예선', '128강', '64강', '32강', '16강', '8강', '4강', '결승']
  const availableRounds = Array.from(new Set(filteredUnassignedByDiv.map(m => roundCategory(m.round))))
  const sortedRounds = [
    ...ROUND_ORDER_LABEL.filter(r => availableRounds.includes(r)),
    ...availableRounds.filter(r => !ROUND_ORDER_LABEL.includes(r)),  // 기타/알수없는 라운드 뒤로
  ]

  const filteredUnassigned = filterRound === 'ALL'
    ? filteredUnassignedByDiv
    : filteredUnassignedByDiv.filter(m => roundCategory(m.round) === filterRound)

  // ── 점수 입력 모달 열기 [FIX V3] 열 때 msg 초기화
  function openScoreEdit(m: VenueMatch) {
    setMsg('')           // 이전 잔류 메시지 초기화
    setEditMatch(m)
    setEditScore(m.score || '')
    setEditWinner(
      m.winner_team_id === m.team_a_id ? 'A' :
      m.winner_team_id === m.team_b_id ? 'B' : ''
    )
  }

  // ── 모달 닫기 (msg도 함께 초기화)
  function closeModal() {
    setEditMatch(null)
    setEditScore('')
    setEditWinner('')
    setMsg('')
  }

  // ── 점수 저장
  async function submitScore() {
    if (!editMatch || !editScore || !editWinner) { setMsg('점수와 승자를 모두 입력해주세요.'); return }
    if (editMatch.is_team_tie) { setMsg('단체전은 여기서 결과를 입력하지 마세요.'); return }
    setSubmitting(true); setMsg('')
    try {
      const winnerId = editWinner === 'A' ? editMatch.team_a_id : editMatch.team_b_id
      // 끝난 경기 정정은 마스터 PIN 으로만 (경기장 PIN 은 서버에서도 거절)
      const { data, error } = isAdmin && editMatch.status === 'FINISHED'
        ? await supabase.rpc('rpc_admin_pin_update_score', {
            p_token: session.admin_token, p_match_id: editMatch.id, p_score: editScore, p_winner_team_id: winnerId,
          })
        : await supabase.rpc('rpc_venue_record_score', {
            p_token: session.token, p_match_id: editMatch.id, p_score: editScore, p_winner_team_id: winnerId,
          })
      if (error) { setMsg('❌ ' + error.message); return }
      if (data && (data as any).success === false) { setMsg('❌ ' + ((data as any).error || '저장 실패')); return }
      const finishedCourt = editMatch.court
      closeModal()
      await loadData()
      // 경기 완료 → 다음 대기 팀에 알림
      if (finishedCourt) notifyCourt(finishedCourt, 'finished')
    } finally {
      setSubmitting(false)
    }
  }

  // ── 경기 시작
  async function startMatch(matchId: string) {
    if (matchId.startsWith('tie_')) return
    setMsg('')
    const item = matches.find(m => m.id === matchId)
    // 같은 선수가 다른 코트에서 경기 중이면 확인 (여러 부서 출전 — 예: 학생 단식+복식)
    const busy = item ? busyElsewhere(item, matches) : []
    if (busy.length > 0 && !confirm(`⚠️ 다른 코트에서 경기 중인 선수가 있습니다.\n\n${describeConflicts(busy)}\n\n그래도 이 경기를 시작할까요?`)) return
    const { error } = await supabase.rpc('rpc_venue_start_match', {
      p_token: session.token,
      p_match_id: matchId,
    })
    if (error) { setMsg('❌ ' + error.message); return }
    await loadData()
    // 경기 시작 → 그 코트의 "다음 대기 팀"에 미리 알림 (선택적, 대시보드와 동일 패턴)
    if (item?.court) notifyCourt(item.court, 'court_changed')
  }

  // ── 코트 배정 헬퍼 ────────────────────────────────────────

  // 다음 court_order 계산 (해당 코트의 max + 1)
  async function nextCourtOrderForMatches(courtName: string): Promise<number> {
    const { data } = await supabase.from('matches')
      .select('court_order').eq('event_id', session.event_id).eq('court', courtName)
      .order('court_order', { ascending: false }).limit(1)
    return (data?.[0]?.court_order || 0) + 1
  }
  async function nextCourtOrderForTies(courtNumber: number): Promise<number> {
    const { data } = await supabase.from('ties')
      .select('court_order').eq('court_number', courtNumber)
      .order('court_order', { ascending: false }).limit(1)
    return (data?.[0]?.court_order || 0) + 1
  }

  // 개인전 경기 코트 배정·해제·순서 (서버: 그 대회 경기 + 내 코트만)
  async function setMatchCourt(matchId: string, court: string | null, order: number | null): Promise<string | null> {
    const { data, error } = await supabase.rpc('rpc_venue_admin_set_match_court', {
      p_token: session.token, p_match_id: matchId, p_court: court, p_court_order: order,
    })
    if (error) return error.message
    if (data && data.success === false) return data.error || '배정 실패'
    return null
  }

  // 개별 배정/해제 (courtName=null → 해제)
  async function assignItem(item: VenueMatch, courtName: string | null): Promise<string | null> {
    // 자기 경기장 코트만 허용 (해제는 예외)
    if (courtName !== null && !sessionCourts.includes(courtName)) {
      return '자기 경기장 코트에만 배정할 수 있습니다.'
    }
    // 진행 중 경기 이동은 경고
    if (item.status === 'IN_PROGRESS' && courtName !== item.court) {
      if (!confirm(`진행 중인 경기입니다.\n${courtName ? `${courtName}으로 이동` : '배정 해제'}하시겠습니까?`)) {
        return 'cancelled'
      }
    }
    if (item.is_team_tie) {
      const tieId = item.id.replace(/^tie_/, '')
      // ⚠️ ties 테이블은 RLS로 anon update 차단됨 → RPC 호출로 처리
      let courtNum: number | null = null
      let nextOrd: number | null = null
      if (courtName !== null) {
        const idx = allVenueCourtNames.indexOf(courtName)
        if (idx < 0) return `코트 "${courtName}" 글로벌 인덱스를 찾을 수 없음`
        courtNum = idx + 1
        nextOrd = await nextCourtOrderForTies(courtNum)
      }
      const { data, error } = await supabase.rpc('rpc_venue_admin_assign_tie_court', {
        p_token: session.token,
        p_tie_id: tieId,
        p_court_number: courtNum,
        p_court_order: nextOrd,
      })
      if (error) return error.message
      if (data && data.success === false) return data.error || '배정 실패'
      return null
    } else {
      // matches 는 직접 수정 불가(025b) — 경기장 세션 토큰으로 서버에서 처리
      // 진행 중 경기 이동: 새 코트에 진행 중 경기가 있으면 막고, 없으면 그 코트 맨 앞(지금 경기)으로
      if (courtName !== null && courtName !== item.court) {
        const live = await planLiveMove(session.event_id, item.id, item.status, courtName)
        if (live?.error) return live.error
        if (live) {
          for (const s of live.shifts || []) {
            const e = await setMatchCourt(s.id, courtName, s.order)
            if (e) return e
          }
          return await setMatchCourt(item.id, courtName, live.order!)
        }
      }
      const nextOrd = courtName === null ? null : await nextCourtOrderForMatches(courtName)
      return await setMatchCourt(item.id, courtName, nextOrd)
    }
  }

  // 코트 변경/배정 알림 발송 (해당 코트 다음 대기 팀에 푸시)
  // ✅ match_date 동봉: 어제 못 끝낸 tie를 잘못 매칭하지 않도록 현재 선택 날짜 명시
  async function notifyCourt(courtName: string, trigger: 'court_changed' | 'finished' = 'court_changed') {
    if (!session?.event_id || !courtName) return
    try {
      const body: any = { event_id: session.event_id, court: courtName, trigger }
      body.venue_token = session.token   // 알림 API 호출자 확인용
      if (dateFilter && dateFilter !== 'ALL') body.match_date = dateFilter
      await fetch('/api/notify/court', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
    } catch {}
  }

  async function handleAssign(item: VenueMatch, courtName: string | null) {
    setAssignMsg('')
    const prevCourt = item.court  // 이동 시 이전 코트도 갱신 알림
    const err = await assignItem(item, courtName)
    if (err === 'cancelled') return
    if (err) { setAssignMsg('❌ ' + err); return }
    setAssignMsg(courtName ? `✅ ${courtName}에 배정됨` : '✅ 배정 해제됨')
    setTimeout(() => setAssignMsg(''), 3000)
    // 푸시 알림: 새로 배정된 코트 + (이동이라면) 이전 코트
    const targets = new Set<string>()
    if (courtName) targets.add(courtName)
    if (prevCourt && prevCourt !== courtName) targets.add(prevCourt)
    for (const c of targets) notifyCourt(c, 'court_changed')
    await loadData()
  }

  // ── 코트·순서 지정: '몇 번 코트, 어느 경기 앞'에 넣기 (뒤 경기는 서버에서 한 칸씩 밀림)
  function placeQueueOf(court: string): PlaceQueueItem[] {
    return dateFilteredMatches
      .filter(x => x.court === court && !x.is_team_tie && x.status !== 'FINISHED' && x.id !== placeItem?.id)
      .sort((a, b) => (a.court_order || 0) - (b.court_order || 0))
      .map(x => ({
        id: x.id, status: x.status, court_order: x.court_order,
        label: `${x.division_name || ''} ${x.group_label ? x.group_label : roundLabelKR(x.round)} · ${x.team_a_name || 'TBD'} vs ${x.team_b_name || 'TBD'}`,
      }))
  }
  async function handlePlace(court: string, beforeId: string | null, setPending: boolean) {
    if (!placeItem) return
    setPlaceBusy(true); setPlaceErr('')
    try {
      const { data, error } = await supabase.rpc('rpc_venue_admin_place_match', {
        p_token: session.token, p_match_id: placeItem.id, p_court: court,
        p_before_match_id: beforeId, p_set_pending: setPending,
      })
      if (error) { setPlaceErr(error.message); return }
      if (data && (data as any).success === false) { setPlaceErr((data as any).error || '저장 실패'); return }
      const prevCourt = placeItem.court
      setPlaceItem(null)
      setAssignMsg(`✅ ${court}에 넣었습니다${(data as any)?.set_pending ? ' (대기 상태로 바꿈)' : ''}`)
      setTimeout(() => setAssignMsg(''), 4000)
      const targets = new Set<string>([court]); if (prevCourt && prevCourt !== court) targets.add(prevCourt)
      for (const c of targets) notifyCourt(c, 'court_changed')
      await loadData()
    } finally { setPlaceBusy(false) }
  }
  // 잘못 켜진 '진행 중' → 대기 (자리는 그대로)
  async function handleSetPending(item: VenueMatch) {
    setPlaceBusy(true); setPlaceErr('')
    try {
      const { data, error } = await supabase.rpc('rpc_venue_admin_set_match_pending', { p_token: session.token, p_match_id: item.id })
      const err = error?.message || (data && (data as any).success === false ? ((data as any).error || '실패') : '')
      if (err) { if (placeItem) setPlaceErr(err); else setAssignMsg('❌ ' + err); return }
      setPlaceItem(null)
      setAssignMsg('✅ 대기 상태로 되돌렸습니다')
      setTimeout(() => setAssignMsg(''), 3000)
      await loadData()
    } finally { setPlaceBusy(false) }
  }

  // ── 자동 배정: ① 미리보기(계획)만 만들고 → ② 확인 후 [이대로 저장] ─────────────
  //    계획 단계에서는 DB를 건드리지 않음. 조/경기 묶음별로 코트를 바꿔 본 뒤 저장. (대시보드와 같은 방식)
  function buildPlan(useHome: boolean): VenuePlan | string {
    if (sessionCourts.length === 0) return '❌ 이 경기장에 코트가 없습니다.'
    const targets = filteredUnassigned
    if (targets.length === 0) return '배정할 미배정 경기가 없습니다.'

    // 각 코트의 현재 로드 (완료 제외, 날짜 필터 기준)
    const loadMap: Record<string, number> = {}
    for (const c of sessionCourts) loadMap[c] = 0
    for (const m of dateFilteredMatches) {
      if (m.court && sessionCourts.includes(m.court) && m.status !== 'FINISHED') {
        loadMap[m.court] = (loadMap[m.court] || 0) + 1
      }
    }
    const before = { ...loadMap }

    // 같은 조는 한 코트에 묶어서 (예선), 조 안에서는 경기번호(=생성) 순, 연속 출전은 피함.
    // 묶음 순서는 첫 경기 번호 순 = 부서·조 생성 순서(1조→2조…). 본선 등 조 없는 경기는 한 경기씩.
    const byNum = (a: VenueMatch, b: VenueMatch) =>
      (a.match_num || '').localeCompare(b.match_num || '', undefined, { numeric: true })
    const groups = new Map<string, VenueMatch[]>()
    for (const m of targets) {
      const key = m.group_id ? `g:${m.division_id}:${m.group_id}` : `m:${m.id}`
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key)!.push(m)
    }
    const ordered = [...groups.entries()]
      .map(([k, list]) => [k, sortGroupMatches(list.sort(byNum))] as const)
      .sort((a, b) => byNum(a[1][0], b[1][0]))

    const leastLoaded = (pool: string[]) => pool.reduce((min, c) => loadMap[c] < loadMap[min] ? c : min, pool[0])
    const bundles: VenuePlanBundle[] = []
    let usedHome = false
    for (const [key, list] of ordered) {
      const first = list[0]
      let court: string
      let note: string | undefined
      if (first.group_id) {
        // 홈 코트: 같은 조 경기 중 이미 이 경기장 코트에 놓인 게 있으면 그 코트로 (조가 쪼개지지 않게)
        const placed = dateFilteredMatches.filter(m => m.group_id === first.group_id && m.court && sessionCourts.includes(m.court))
        const cnt: Record<string, number> = {}
        for (const m of placed) cnt[m.court!] = (cnt[m.court!] || 0) + 1
        const home = Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a])[0]
        court = home || leastLoaded(sessionCourts)
        if (home) note = '홈 코트'
      } else {
        // 본선: 그 부서 예선을 치른 (이 경기장) 코트 우선
        const homeSet = new Set(dateFilteredMatches
          .filter(m => m.division_id === first.division_id && m.group_id && m.court && sessionCourts.includes(m.court))
          .map(m => m.court!))
        const pool = useHome ? sessionCourts.filter(c => homeSet.has(c)) : []
        if (pool.length > 0) usedHome = true
        court = leastLoaded(pool.length > 0 ? pool : sessionCourts)
      }
      loadMap[court] += list.length
      const gl = first.group_label || (first.group_id ? groupLabels[first.group_id] : '') || ''
      const title = first.group_id
        ? `${first.division_name ? first.division_name + ' ' : ''}${gl || '조'}`
        : `${first.division_name ? first.division_name + ' ' : ''}${roundLabelKR(first.round)} ${first.match_num || ''}`.trim()
      bundles.push({ key, title, court, note, items: list })
    }
    const hasFinals = bundles.some(b => !b.items[0].group_id)
    return { bundles, before, hasFinals, usedHome }
  }

  function autoAssign() {
    const r = buildPlan(preferHome)
    if (typeof r === 'string') { setAssignMsg(r); return }
    setAssignMsg('')
    setPlan(r)
  }

  // 본선 홈 코트 우선 켜고 끄기 → 미리보기 다시 계산 (사용자가 옮긴 코트는 초기화)
  function togglePreferHome(v: boolean) {
    setPreferHome(v)
    const r = buildPlan(v)
    setPlan(typeof r === 'string' ? null : r)
  }

  function movePlanBundle(key: string, court: string) {
    setPlan(p => p ? { ...p, bundles: p.bundles.map(b => b.key === key ? { ...b, court, note: undefined } : b) } : p)
  }

  // 미리보기 확정: 묶음 순서대로 각 코트 대기열 맨 뒤에 붙임
  async function applyPlan() {
    if (!plan) return
    setAssigning(true)
    try {
      const cur = new Map(matches.map(m => [m.id, m]))
      let successCount = 0, skipped = 0, failed = 0
      const touchedCourts = new Set<string>()
      for (const b of plan.bundles) {
        for (const item of b.items) {
          // 미리보기 보는 사이에 다른 곳에서 이미 배정됐으면 건너뜀
          if (cur.get(item.id)?.court) { skipped++; continue }
          const err = await assignItem(item, b.court)
          if (err) { failed++; continue }
          successCount++
          touchedCourts.add(b.court)
        }
      }
      const extra = [skipped ? `이미 배정돼 건너뜀 ${skipped}` : '', failed ? `실패 ${failed}` : ''].filter(Boolean).join(', ')
      setAssignMsg(`${failed ? '❌' : '✅'} ${successCount}경기 자동 배정 완료${extra ? ` (${extra})` : ''}`)
      setTimeout(() => setAssignMsg(''), 4000)
      setPlan(null)
      // 새로 배정된 코트들에 일괄 알림 발송
      for (const c of touchedCourts) notifyCourt(c, 'court_changed')
      await loadData()
    } finally {
      setAssigning(false)
    }
  }

  // ── 코트 내 순서 변경 (▲▼) ──
  //    ties는 RLS로 anon update 차단되므로 RPC 사용
  async function handleMoveOrder(item: VenueMatch, direction: 'up' | 'down') {
    if (!item.court) return
    // 같은 코트라도 다른 날(부서 경기일) 경기와는 바꾸지 않음
    const courtMatches = dateFilteredMatches
      .filter(m => m.court === item.court)
      .sort((a, b) => (a.court_order || 0) - (b.court_order || 0))
    const idx = courtMatches.findIndex(m => m.id === item.id)
    const swapIdx = direction === 'up' ? idx - 1 : idx + 1
    if (swapIdx < 0 || swapIdx >= courtMatches.length) return
    const other = courtMatches[swapIdx]

    // tie용 court_order 업데이트 (RPC)
    const updateTieOrder = async (tieRowId: string, newOrder: number | null, courtName: string) => {
      const courtIdx = allVenueCourtNames.indexOf(courtName)
      const courtNum = courtIdx >= 0 ? courtIdx + 1 : null
      if (courtNum === null) return
      await supabase.rpc('rpc_venue_admin_assign_tie_court', {
        p_token: session.token,
        p_tie_id: tieRowId,
        p_court_number: courtNum,
        p_court_order: newOrder,
      })
    }

    if (item.is_team_tie && other.is_team_tie) {
      const tieId = item.id.replace(/^tie_/, '')
      const otherId = other.id.replace(/^tie_/, '')
      await updateTieOrder(tieId, other.court_order, item.court)
      await updateTieOrder(otherId, item.court_order, item.court)
    } else if (item.is_team_tie) {
      const tieId = item.id.replace(/^tie_/, '')
      await updateTieOrder(tieId, other.court_order, item.court)
      await setMatchCourt(other.id, other.court, item.court_order)
    } else if (other.is_team_tie) {
      const otherId = other.id.replace(/^tie_/, '')
      await setMatchCourt(item.id, item.court, other.court_order)
      await updateTieOrder(otherId, item.court_order, item.court)
    } else {
      await setMatchCourt(item.id, item.court, other.court_order)
      await setMatchCourt(other.id, other.court, item.court_order)
    }
    await loadData()
  }

  function handleLogout() {
    sessionStorage.removeItem('venue_session')
    router.push(isAdmin ? '/admin-pin/manage' : '/venue')
  }

  if (!session) return null

  return (
    <div className="min-h-screen bg-stone-50">

      {/* ── 헤더 [FIX V4] courts 없을 때 빈 문자열 대신 로딩 표시 */}
      <header className="bg-orange-500 text-white sticky top-0 z-10 shadow-md">
        <div className="max-w-6xl mx-auto px-4 py-3 flex items-center justify-between">
          <div>
            <h1 className="font-bold text-lg leading-tight">
              {session.venue_name}
              {isAdmin && <span className="ml-2 align-middle text-[11px] bg-red-700 px-2 py-0.5 rounded-full">🛡 코트 관리</span>}
            </h1>
            <p className="text-xs text-white/70 mt-0.5">
              {allCourtKeys.length > 0 ? allCourtKeys.join(' · ') : '코트 배정 대기 중...'}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs text-white/50">{lastUpdate.toLocaleTimeString('ko-KR')}</span>
            <button onClick={() => loadData()}
              className="text-xs bg-white/20 hover:bg-white/30 px-3 py-1.5 rounded-lg transition-all">
              🔄
            </button>
            <button onClick={handleLogout} className="text-xs text-white/70 hover:text-white px-2">
              {isAdmin ? '← 관리자 도구' : '로그아웃'}
            </button>
          </div>
        </div>

        {/* 코트 / 대진표 */}
        <div className="max-w-6xl mx-auto px-4 pb-2 grid grid-cols-2 gap-2">
          {([['courts', '🏟 코트'], ['bracket', '🏆 대진표']] as const).map(([v, label]) => (
            <button key={v} onClick={() => setView(v)}
              className={`py-2 rounded-lg text-sm font-bold transition-all ${view === v ? 'bg-white text-orange-600' : 'bg-white/20 text-white'}`}>
              {label}
            </button>
          ))}
        </div>

        {view === 'courts' && <>
        {/* 날짜 탭 (부서 match_date가 2일 이상일 때만) */}
        {(() => {
          const dates = [...new Set(Object.values(divMatchDates))].sort()
          if (dates.length < 2) return null
          return (
            <div className="max-w-6xl mx-auto px-4 pb-1 flex gap-1 overflow-x-auto">
              {dates.map(d => {
                const lbl = new Date(d).toLocaleDateString('ko-KR', { month: 'numeric', day: 'numeric', weekday: 'short' })
                return (
                  <button key={d} onClick={() => setDateFilter(d)}
                    className={`px-3 py-1 rounded-full text-xs font-medium whitespace-nowrap transition-all ${
                      dateFilter === d ? 'bg-white text-orange-600 font-bold' : 'bg-white/20 text-white'
                    }`}>
                    📅 {lbl}
                  </button>
                )
              })}
            </div>
          )
        })()}

        {/* 부서 필터 탭 */}
        {divisionNames.length > 1 && (
          <div className="max-w-6xl mx-auto px-4 pb-2 flex gap-1 overflow-x-auto">
            <button onClick={() => setFilterDiv('ALL')}
              className={`px-3 py-1 rounded-full text-xs font-medium whitespace-nowrap transition-all ${
                filterDiv === 'ALL' ? 'bg-white text-orange-600 font-bold' : 'bg-white/20 text-white'
              }`}>
              전체
            </button>
            {divisionNames.map(n => (
              <button key={n} onClick={() => setFilterDiv(n)}
                className={`px-3 py-1 rounded-full text-xs font-medium whitespace-nowrap transition-all ${
                  filterDiv === n ? 'bg-white text-orange-600 font-bold' : 'bg-white/20 text-white'
                }`}>
                {n}
              </button>
            ))}
          </div>
        )}
        </>}
      </header>

      {view === 'bracket' && (
        <main className="max-w-2xl mx-auto px-4 py-4">
          <AdminBracketView eventId={session.event_id} />
        </main>
      )}

      {view === 'courts' && <main className="max-w-6xl mx-auto px-4 py-4">

        {/* 전체 메시지 */}
        {msg && !editMatch && (
          <div className={`mb-3 p-3 rounded-xl text-sm font-medium ${
            msg.startsWith('✅') ? 'bg-green-50 text-green-700 border border-green-200'
                                 : 'bg-red-50 text-red-600 border border-red-200'
          }`}>
            {msg}
          </div>
        )}

        {loading ? (
          <div className="flex items-center justify-center py-20">
            <div className="text-center">
              <div className="inline-block w-8 h-8 border-4 border-orange-500 border-t-transparent rounded-full animate-spin mb-3" />
              <p className="text-stone-400 text-sm">불러오는 중...</p>
            </div>
          </div>
        ) : (
          <div className="space-y-4">

            {/* 이름 검색 — 선수가 물어볼 때 코트·순서 바로 안내 */}
            <div className="bg-white border border-stone-200 rounded-xl p-3">
              <div className="flex items-center gap-2">
                <input
                  type="search" value={nameQuery} onChange={e => setNameQuery(e.target.value)}
                  placeholder="🔍 이름·클럽 검색 (어느 코트, 몇 번째인지)"
                  className="flex-1 min-w-0 border border-stone-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-orange-400" />
                {nameQuery && (
                  <button onClick={() => setNameQuery('')}
                    className="text-xs text-stone-500 px-3 py-2 rounded-lg border border-stone-200 hover:bg-stone-50 whitespace-nowrap">
                    지우기
                  </button>
                )}
              </div>
              {nameQ && (
                nameHits.length === 0 ? (
                  <p className="mt-2 text-sm text-stone-400 text-center py-2">찾는 이름의 경기가 없습니다.</p>
                ) : (
                  <div className="mt-2 space-y-1.5 max-h-[45vh] overflow-y-auto">
                    <p className="text-xs text-stone-400">{nameHits.length}경기</p>
                    {nameHits.map(({ m, ahead }) => {
                      const rl = roundLabelKR(m.round)
                      const statusText =
                        m.status === 'FINISHED' ? `완료${m.score ? ' ' + m.score : ''}` :
                        m.status === 'IN_PROGRESS' ? '🔴 진행중' :
                        !m.court ? '코트 미배정' :
                        ahead === 0 ? '▶ 다음 차례' : `앞에 ${ahead}경기`
                      const statusStyle =
                        m.status === 'FINISHED' ? 'bg-stone-100 text-stone-500' :
                        m.status === 'IN_PROGRESS' ? 'bg-red-100 text-red-700' :
                        !m.court ? 'bg-amber-100 text-amber-700' :
                        ahead === 0 ? 'bg-orange-100 text-orange-700' : 'bg-blue-50 text-blue-700'
                      return (
                        <div key={m.id} className="border border-stone-200 rounded-lg px-3 py-2">
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0 text-xs text-stone-500">
                              <span className="font-bold text-sm text-[#2d5016]">📍 {m.court || '미배정'}</span>
                              {m.court && <span className="ml-1 font-mono">#{m.court_order}</span>}
                              <span className="ml-2">{m.division_name || '-'} · {m.group_label ? `${rl} ${m.group_label}` : rl}</span>
                            </div>
                            <span className={`text-xs font-bold px-2 py-0.5 rounded-full whitespace-nowrap flex-shrink-0 ${statusStyle}`}>
                              {statusText}
                            </span>
                          </div>
                          <div className="mt-1 text-sm font-semibold text-stone-800 leading-snug">
                            <span className={hitSearch(m.team_a_name, nameQ) ? HIT_CLASS : ''}>{m.team_a_name || 'TBD'}</span>
                            <span className="mx-1.5 text-xs font-normal text-stone-400">vs</span>
                            <span className={hitSearch(m.team_b_name, nameQ) ? HIT_CLASS : ''}>{m.team_b_name || 'TBD'}</span>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )
              )}
            </div>

            {/* 배정 메시지 */}
            {assignMsg && (
              <div className={`p-2.5 rounded-xl text-sm font-medium ${
                assignMsg.startsWith('✅') ? 'bg-green-50 text-green-700' : 'bg-red-50 text-red-600'
              }`}>
                {assignMsg}
              </div>
            )}

            {/* 미배정 배너 — 라운드 필터 + 드롭다운 + 자동배정 (마스터 PIN 만) */}
            {isAdmin && filteredUnassignedByDiv.length > 0 && (
              <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-xl">⏳</span>
                    <p className="text-sm font-bold text-amber-800">
                      배정 대기 {filteredUnassigned.length}경기
                      {filterRound !== 'ALL' && <span className="text-amber-600 font-normal ml-1">({filterRound})</span>}
                      {filterDiv !== 'ALL' && <span className="text-amber-600 font-normal ml-1">· {filterDiv}</span>}
                    </p>
                  </div>
                  <button onClick={autoAssign} disabled={assigning || sessionCourts.length === 0}
                    className="text-xs bg-amber-600 hover:bg-amber-700 disabled:opacity-40 text-white px-3 py-2 rounded-lg font-bold whitespace-nowrap">
                    {assigning ? '배정중...' : '🎯 자동 배정 미리보기'}
                  </button>
                </div>

                {/* 라운드 탭 */}
                {sortedRounds.length > 1 && (
                  <div className="flex gap-1 overflow-x-auto -mx-1 px-1 pb-1">
                    <button onClick={() => setFilterRound('ALL')}
                      className={`px-3 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap transition-all ${
                        filterRound === 'ALL'
                          ? 'bg-amber-600 text-white shadow'
                          : 'bg-white text-amber-700 border border-amber-200 hover:bg-amber-100'
                      }`}>
                      전체 <span className="opacity-70">({filteredUnassignedByDiv.length})</span>
                    </button>
                    {sortedRounds.map(r => {
                      const count = filteredUnassignedByDiv.filter(m => roundCategory(m.round) === r).length
                      return (
                        <button key={r} onClick={() => setFilterRound(r)}
                          className={`px-3 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap transition-all ${
                            filterRound === r
                              ? 'bg-amber-600 text-white shadow'
                              : 'bg-white text-amber-700 border border-amber-200 hover:bg-amber-100'
                          }`}>
                          {r} <span className="opacity-70">({count})</span>
                        </button>
                      )
                    })}
                  </div>
                )}

                {filteredUnassigned.length === 0 ? (
                  <div className="text-center py-6 text-amber-500 text-sm">
                    이 라운드에 미배정 경기가 없습니다.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {filteredUnassigned.map(m => (
                      <CourtAssignRow key={m.id} m={m} courts={sessionCourts}
                        onAssign={(c) => handleAssign(m, c)} />
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* 코트 카드 그리드 */}
            {allCourtKeys.length === 0 ? (
              <div className="text-center py-16 text-stone-400">
                <div className="text-4xl mb-3">🎾</div>
                <p className="font-medium">배정된 코트가 없습니다</p>
                <p className="text-sm mt-1">마스터 PIN(관리자 도구)에서 코트를 배정해주세요.</p>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
                {allCourtKeys.map(court => {
                  const courtMatches = (byCourt.get(court) || [])
                    .sort((a, b) => (a.court_order || 0) - (b.court_order || 0))

                  const inProgressMatch = courtMatches.find(m => m.status === 'IN_PROGRESS')
                  // 한 코트에 '진행 중'이 여러 개면 나머지도 보여 줌 (예전엔 첫 번째만 보여 나머지가 화면에서 사라졌음)
                  const extraLive       = courtMatches.filter(m => m.status === 'IN_PROGRESS' && m !== inProgressMatch)
                  const pendingMatches  = courtMatches.filter(m => m.status === 'PENDING')
                  const finishedMatches = courtMatches.filter(m => m.status === 'FINISHED')
                  const isLive          = !!inProgressMatch
                  const totalCount      = courtMatches.length
                  const finishedCount   = finishedMatches.length

                  // 대기 순서 계산
                  const activeIdx       = courtMatches.findIndex(m => m.status === 'IN_PROGRESS')
                  const firstPendingIdx = courtMatches.findIndex(m => m.status === 'PENDING')
                  const currentIdx      = activeIdx >= 0 ? activeIdx : firstPendingIdx

                  return (
                    <div key={court} className={`bg-white rounded-xl overflow-hidden shadow-sm transition-all border-2 ${
                      isLive ? 'border-red-400 shadow-red-100' : 'border-stone-200'
                    }`}>

                      {/* 코트 헤더 */}
                      <div className={`px-4 py-3 flex items-center justify-between ${
                        isLive ? 'bg-red-700' : 'bg-[#2d5016]'
                      } text-white`}>
                        <div className="flex items-center gap-2 min-w-0">
                          <span className={`font-bold truncate ${court.length > 6 ? 'text-sm' : 'text-base'}`}>
                            {court}
                          </span>
                          {isLive && (
                            <span className="text-[10px] bg-white/25 px-2 py-0.5 rounded-full animate-pulse flex-shrink-0 font-semibold">
                              LIVE
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2 flex-shrink-0">
                          <span className="text-white/60 text-xs tabular-nums">{finishedCount}/{totalCount}</span>
                          {totalCount > 0 && (
                            <div className="w-12 h-1.5 bg-white/20 rounded-full overflow-hidden">
                              <div
                                className="h-full bg-white/70 rounded-full transition-all duration-500"
                                style={{ width: `${(finishedCount / totalCount) * 100}%` }}
                              />
                            </div>
                          )}
                        </div>
                      </div>

                      {/* 경기 목록 */}
                      <div className="p-2 space-y-1.5 max-h-[55vh] overflow-y-auto">

                        {/* 현재 진행 중 */}
                        {inProgressMatch && (
                          <CourtMatchCard
                            m={inProgressMatch}
                            badge="🔴 진행중"
                            badgeStyle="bg-red-50 border-red-300"
                            hit={!!nameQ && isNameHit(inProgressMatch)}
                            conflicts={courtConflicts.get(inProgressMatch.id)}
                            canStart={false}
                            onStart={() => {}}
                            onScore={() => openScoreEdit(inProgressMatch)}
                            onTieScore={() => setTieScore(inProgressMatch)}
                            courts={sessionCourts}
                            onAssign={isAdmin ? (c) => handleAssign(inProgressMatch, c) : undefined}
                            onPlace={isAdmin && !inProgressMatch.is_team_tie ? () => { setPlaceErr(''); setPlaceItem(inProgressMatch) } : undefined}
                            onSetPending={isAdmin && !inProgressMatch.is_team_tie && extraLive.length > 0 ? () => handleSetPending(inProgressMatch) : undefined}
                          />
                        )}

                        {/* 같은 코트에 겹쳐 켜진 '진행 중' 경기들 */}
                        {extraLive.map(m => (
                          <CourtMatchCard
                            key={m.id}
                            m={m}
                            badge="⚠ 진행중 겹침"
                            badgeStyle="bg-red-50 border-red-300 border-dashed"
                            hit={!!nameQ && isNameHit(m)}
                            conflicts={courtConflicts.get(m.id)}
                            canStart={false}
                            onStart={() => {}}
                            onScore={() => openScoreEdit(m)}
                            onTieScore={() => setTieScore(m)}
                            courts={sessionCourts}
                            onAssign={isAdmin ? (c) => handleAssign(m, c) : undefined}
                            onPlace={isAdmin && !m.is_team_tie ? () => { setPlaceErr(''); setPlaceItem(m) } : undefined}
                            onSetPending={isAdmin && !m.is_team_tie ? () => handleSetPending(m) : undefined}
                          />
                        ))}

                        {/* 대기 경기들 */}
                        {pendingMatches.map(m => {
                          const allIdx = courtMatches.indexOf(m)
                          let badge = ''
                          let badgeStyle = 'border-stone-200 bg-white'
                          if (currentIdx >= 0 && allIdx === currentIdx) {
                            badge = '▶ 현재 대기'; badgeStyle = 'bg-orange-50 border-orange-200'
                          } else if (currentIdx >= 0 && allIdx === currentIdx + 1) {
                            badge = '다음'; badgeStyle = 'bg-amber-50 border-amber-200'
                          } else if (currentIdx >= 0 && allIdx === currentIdx + 2) {
                            badge = '대기'; badgeStyle = 'bg-stone-50 border-stone-200'
                          }
                          const isFirstPending = pendingMatches.indexOf(m) === 0
                          const canStart = !inProgressMatch && isFirstPending && !m.is_team_tie
                          return (
                            <CourtMatchCard
                              key={m.id}
                              m={m}
                              badge={badge}
                              badgeStyle={badgeStyle}
                              hit={!!nameQ && isNameHit(m)}
                              conflicts={courtConflicts.get(m.id)}
                              canStart={canStart}
                              onStart={() => startMatch(m.id)}
                              onScore={() => openScoreEdit(m)}
                              onTieScore={() => setTieScore(m)}
                              courts={sessionCourts}
                              onAssign={isAdmin ? (c) => handleAssign(m, c) : undefined}
                              onPlace={isAdmin && !m.is_team_tie ? () => { setPlaceErr(''); setPlaceItem(m) } : undefined}
                              onMoveUp={isAdmin && allIdx > 0 ? () => handleMoveOrder(m, 'up') : undefined}
                              onMoveDown={isAdmin && allIdx < courtMatches.length - 1 ? () => handleMoveOrder(m, 'down') : undefined}
                            />
                          )
                        })}

                        {/* 완료 경기 접기 */}
                        {finishedMatches.length > 0 && (
                          <FinishedSection items={finishedMatches} onScore={isAdmin ? openScoreEdit : undefined} />
                        )}

                        {totalCount === 0 && (
                          <div className="text-center py-8 text-stone-300">
                            <div className="text-3xl mb-1">🎾</div>
                            <div className="text-xs">배정된 경기 없음</div>
                          </div>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )}
      </main>}

      {/* 자동 배정 미리보기 — 모바일: 아래에서 올라오는 시트 / PC: 가운데 창 */}
      {plan && (() => {
        const total = plan.bundles.reduce((n, b) => n + b.items.length, 0)
        const usedCourts = sessionCourts.filter(c => plan.bundles.some(b => b.court === c))
        const emptyCourts = sessionCourts.filter(c => !usedCourts.includes(c))
        return (
          <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40"
            onClick={() => { if (!assigning) setPlan(null) }}>
            <div className="bg-white w-full sm:max-w-lg rounded-t-2xl sm:rounded-2xl max-h-[88vh] flex flex-col shadow-xl"
              onClick={e => e.stopPropagation()}>
              {/* 헤더 */}
              <div className="px-4 pt-2 pb-3 border-b">
                <div className="mx-auto w-10 h-1 rounded-full bg-stone-300 mb-2 sm:hidden" />
                <div className="flex items-center justify-between">
                  <h3 className="font-bold text-base">👀 자동 배정 미리보기 <span className="text-amber-600">{total}경기</span></h3>
                  <button aria-label="닫기" disabled={assigning} onClick={() => setPlan(null)}
                    className="w-10 h-10 -mr-2 flex items-center justify-center text-stone-400 text-xl">✕</button>
                </div>
                <p className="text-xs text-amber-700">아직 저장 안 됨 · 코트를 바꾸려면 오른쪽 칸을 누르세요</p>
                {plan.hasFinals && (
                  <label className="mt-2 flex items-center gap-2 text-sm text-stone-600">
                    <input type="checkbox" className="w-5 h-5 accent-amber-600" checked={preferHome}
                      onChange={e => togglePreferHome(e.target.checked)} disabled={assigning} />
                    본선은 그 부서 예선 코트 우선
                  </label>
                )}
              </div>

              {/* 코트별 목록 */}
              <div className="flex-1 overflow-y-auto overscroll-contain px-3 py-3 space-y-3">
                {usedCourts.map(c => {
                  const bs = plan.bundles.filter(b => b.court === c)
                  const added = bs.reduce((n, b) => n + b.items.length, 0)
                  return (
                    <section key={c} className="rounded-xl border border-stone-200 overflow-hidden">
                      <div className="flex items-center justify-between px-3 py-2 bg-[#2d5016] text-white">
                        <span className="font-bold">{c}</span>
                        <span className="text-xs text-white/70">기존 {plan.before[c] || 0} + 새 {added}</span>
                      </div>
                      <div className="divide-y divide-stone-100">
                        {bs.map(b => (
                          <div key={b.key} className="px-3 py-2.5">
                            <div className="flex items-center gap-2">
                              <div className="min-w-0 flex-1">
                                <p className="text-sm font-semibold truncate">
                                  {b.title}
                                  {b.note && <span className="ml-1.5 text-[10px] px-1.5 py-0.5 rounded bg-green-50 text-green-700 border border-green-200 align-middle">{b.note}</span>}
                                </p>
                                <p className="text-[11px] text-stone-400">{b.items.length}경기</p>
                              </div>
                              {/* 16px 이상 — iOS에서 누를 때 화면 확대 방지 */}
                              <select value={b.court} onChange={e => movePlanBundle(b.key, e.target.value)} disabled={assigning}
                                className="h-11 min-w-[6.5rem] border border-stone-300 rounded-lg px-2 text-base bg-white flex-shrink-0">
                                {sessionCourts.map(x => <option key={x} value={x}>{x}</option>)}
                              </select>
                            </div>
                            <ul className="mt-1.5 space-y-0.5">
                              {b.items.map(it => (
                                <li key={it.id} className="text-xs text-stone-500 truncate">· {it.team_a_name || 'TBD'} vs {it.team_b_name || 'TBD'}</li>
                              ))}
                            </ul>
                          </div>
                        ))}
                      </div>
                    </section>
                  )
                })}
                {emptyCourts.length > 0 && (
                  <p className="text-xs text-stone-400 px-1">
                    새 배정 없음: {emptyCourts.map(c => `${c}(대기 ${plan.before[c] || 0})`).join(', ')}
                  </p>
                )}
              </div>

              {/* 하단 버튼 — 아이폰 홈 바 영역 피함 */}
              <div className="border-t px-3 pt-3 flex gap-2" style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}>
                <button onClick={() => setPlan(null)} disabled={assigning}
                  className="flex-1 h-12 rounded-xl border border-stone-300 text-stone-600 font-medium">취소</button>
                <button onClick={applyPlan} disabled={assigning}
                  className="flex-[2] h-12 rounded-xl bg-amber-600 active:bg-amber-700 disabled:opacity-50 text-white font-bold">
                  {assigning ? '저장 중...' : `✅ 이대로 저장 (${total}경기)`}
                </button>
              </div>
            </div>
          </div>
        )
      })()}

      {/* ── 코트·순서 지정 창 */}
      {placeItem && (
        <PlaceMatchSheet
          title={`${placeItem.division_name || ''} ${placeItem.group_label ? placeItem.group_label : roundLabelKR(placeItem.round)} · ${placeItem.team_a_name || 'TBD'} vs ${placeItem.team_b_name || 'TBD'}`}
          status={placeItem.status}
          currentCourt={placeItem.court}
          courts={sessionCourts}
          queueOf={placeQueueOf}
          busy={placeBusy}
          error={placeErr}
          onPlace={handlePlace}
          onUnassign={() => { const it = placeItem; setPlaceItem(null); handleAssign(it, null) }}
          onSetPending={() => handleSetPending(placeItem)}
          onClose={() => setPlaceItem(null)}
        />
      )}

      {/* ── 단체전 복식 점수 시트 */}
      {tieScore && (
        <VenueTieScoreSheet
          tieId={tieScore.id.replace(/^tie_/, '')}
          token={session.token}
          court={tieScore.court}
          onClose={() => setTieScore(null)}
          onSaved={() => { loadData() }}
        />
      )}

      {/* ── 점수 입력 모달 */}
      {editMatch && (
        <div className="fixed inset-0 bg-black/60 flex items-end sm:items-center justify-center z-50 p-0 sm:p-4"
          onClick={closeModal}>
          <div className="bg-white rounded-t-2xl sm:rounded-2xl w-full sm:max-w-md p-6 shadow-2xl"
            onClick={e => e.stopPropagation()}>

            {/* 경기 정보 바 */}
            <div className="flex items-center gap-3 mb-4">
              <div className={`w-1.5 h-10 rounded-full flex-shrink-0 ${
                editMatch.status === 'IN_PROGRESS' ? 'bg-red-500' :
                editMatch.status === 'FINISHED'    ? 'bg-green-500' : 'bg-stone-300'
              }`} />
              <div>
                <p className="font-bold text-base leading-tight">
                  {editMatch.court}
                  <span className="text-stone-400 font-normal text-sm ml-1">#{editMatch.court_order}</span>
                </p>
                <p className="text-xs text-stone-400 mt-0.5">{editMatch.division_name} · {editMatch.round}</p>
              </div>
            </div>

            {/* 참가자 잠금 알림 */}
            {editMatch.locked_by_participant && (
              <div className="mb-3 p-2.5 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-700 flex items-center gap-2">
                🔒 참가자가 이미 입력한 결과입니다.
              </div>
            )}

            {/* 팀명 VS */}
            <div className="flex items-center gap-3 my-5">
              <div className="flex-1 text-center">
                <p className="font-bold text-base leading-tight break-words">{editMatch.team_a_name || 'TBD'}</p>
              </div>
              <span className="text-stone-200 font-light text-2xl flex-shrink-0">VS</span>
              <div className="flex-1 text-center">
                <p className="font-bold text-base leading-tight break-words">{editMatch.team_b_name || 'TBD'}</p>
              </div>
            </div>

            {/* 점수 입력 */}
            <div className="mb-4">
              <label className="text-xs text-stone-500 font-medium mb-1.5 block">점수</label>
              <input
                type="text"
                inputMode="text"
                placeholder="예: 6:4"
                value={editScore}
                onChange={e => setEditScore(e.target.value)}
                className="w-full border-2 border-stone-200 focus:border-orange-400 rounded-xl px-4 py-3 text-center text-2xl font-bold outline-none transition-colors"
                autoFocus
              />
            </div>

            {/* 승자 선택 */}
            <div className="mb-4">
              <label className="text-xs text-stone-500 font-medium mb-1.5 block">승자</label>
              <div className="flex gap-2">
                <button onClick={() => setEditWinner('A')}
                  className={`flex-1 py-3 rounded-xl text-sm font-bold border-2 transition-all ${
                    editWinner === 'A'
                      ? 'bg-orange-500 text-white border-orange-500 shadow-md'
                      : 'border-stone-200 text-stone-600 hover:border-orange-300'
                  }`}>
                  {editMatch.team_a_name || 'A팀'}
                </button>
                <button onClick={() => setEditWinner('B')}
                  className={`flex-1 py-3 rounded-xl text-sm font-bold border-2 transition-all ${
                    editWinner === 'B'
                      ? 'bg-orange-500 text-white border-orange-500 shadow-md'
                      : 'border-stone-200 text-stone-600 hover:border-orange-300'
                  }`}>
                  {editMatch.team_b_name || 'B팀'}
                </button>
              </div>
            </div>

            {/* 인라인 에러 메시지 */}
            {msg && (
              <p className={`text-xs text-center mb-3 ${msg.startsWith('✅') ? 'text-green-600' : 'text-red-500'}`}>
                {msg}
              </p>
            )}

            {/* 버튼 */}
            <div className="flex gap-2">
              <button onClick={closeModal}
                className="flex-1 py-3 rounded-xl border-2 border-stone-200 text-sm font-medium text-stone-600 hover:bg-stone-50 transition-all">
                취소
              </button>
              <button onClick={submitScore} disabled={submitting || !editScore || !editWinner}
                className="flex-[2] py-3 rounded-xl bg-orange-500 text-white font-bold text-sm hover:bg-orange-600 disabled:opacity-40 transition-all shadow-md">
                {submitting ? '저장 중...' : '✅ 결과 저장'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// ── 코트 경기 카드 (재배정 드롭다운 포함)
function CourtMatchCard({ m, badge, badgeStyle, hit, conflicts, canStart, onStart, onScore, onTieScore, courts, onAssign, onPlace, onSetPending, onMoveUp, onMoveDown }: {
  m: VenueMatch
  badge: string
  badgeStyle: string
  hit?: boolean   // 이름 검색에 걸린 경기 (파란 테두리)
  conflicts?: PlayerConflict[]
  canStart: boolean
  onStart: () => void
  onScore: () => void
  onTieScore?: () => void   // 단체전 복식 점수 시트
  courts: string[]
  onAssign?: (court: string | null) => void   // 없으면 코트 이동 버튼 숨김 (경기장 PIN)
  onPlace?: () => void        // 있으면 📍 이 '코트·순서 지정' 창을 엶 (개인전, 마스터 PIN)
  onSetPending?: () => void   // 겹쳐 켜진 '진행 중'을 대기로
  onMoveUp?: () => void
  onMoveDown?: () => void
}) {
  const isInProgress = m.status === 'IN_PROGRESS'
  const [showMove, setShowMove] = useState(false)
  const rLabel = roundLabelKR(m.round)
  const roundText = m.group_label ? `${rLabel} ${m.group_label}` : rLabel
  // 단체전 시작 전: 팀별 오더 제출 표시 (양 팀 다 정해진 대전만)
  const showLineup = !!m.is_team_tie && m.status === 'PENDING' && !!m.team_a_id && !!m.team_b_id
  const lineupMark = (done?: boolean) => (
    <span className={`ml-1.5 text-[10px] font-bold px-1.5 py-0.5 rounded align-middle ${
      done ? 'bg-green-100 text-green-700' : 'bg-red-50 text-red-500'
    }`}>
      {done ? '오더 ✓' : '오더 미제출'}
    </span>
  )
  // 칸 전체를 누르면 점수 입력 (상대 미정이면 열지 않음). 안쪽 버튼들은 전파를 막아 각자 동작.
  const canTapScore = !!m.team_a_id && !!m.team_b_id && (m.is_team_tie ? !!onTieScore : true)
  const handleTap = () => {
    if (!canTapScore) return
    if (m.is_team_tie) onTieScore?.()
    else onScore()
  }
  return (
    <div onClick={handleTap}
      className={`rounded-xl border-2 p-3 transition-all ${badgeStyle} ${canTapScore ? 'cursor-pointer active:brightness-95' : ''} ${hit ? 'ring-2 ring-blue-500' : ''}`}>
      <div className="flex items-center justify-between mb-2 gap-1">
        <div className="flex items-center gap-1.5 min-w-0 flex-1 flex-wrap">
          <span className="text-xs font-mono text-stone-400 flex-shrink-0">#{m.court_order}</span>
          {badge && (
            <span className={`text-[10px] font-bold flex-shrink-0 ${
              badge.includes('진행') ? 'text-red-600' :
              badge.includes('현재') ? 'text-orange-600' :
              badge.includes('다음') ? 'text-amber-600' : 'text-stone-400'
            }`}>
              {badge}
            </span>
          )}
          {m.is_team_tie && (
            <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-blue-600 text-white">단체</span>
          )}
          <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${m.is_team_tie ? 'bg-blue-100 text-blue-700' : 'bg-stone-100 text-stone-600'}`}>
            {m.division_name || '-'}
          </span>
          <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${m.is_team_tie ? 'bg-blue-50 text-blue-600' : 'bg-amber-50 text-amber-700'}`}>
            {roundText}
          </span>
          {showLineup && (
            <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${
              m.lineup_revealed ? 'bg-green-600 text-white' : 'bg-amber-100 text-amber-700'
            }`}>
              {m.lineup_revealed ? '오더 완료' : `오더 ${(m.lineup_a ? 1 : 0) + (m.lineup_b ? 1 : 0)}/2`}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1 flex-shrink-0 ml-1" onClick={e => e.stopPropagation()}>
          {canStart && (
            <button onClick={onStart}
              className="text-xs bg-red-500 text-white px-2.5 py-1 rounded-lg hover:bg-red-600 font-bold transition-all shadow-sm">
              ▶ 시작
            </button>
          )}
          {m.is_team_tie && onTieScore && (
            <button onClick={onTieScore}
              className={`text-xs px-2 py-1 rounded-lg transition-all ${
                isInProgress ? 'bg-orange-100 text-orange-600 hover:bg-orange-200 font-semibold' : 'text-stone-400 hover:text-blue-500 hover:bg-blue-50'
              }`}>
              {isInProgress ? '복식 점수' : '✏'}
            </button>
          )}
          {!m.is_team_tie && (
            <button onClick={onScore}
              className={`text-xs px-2 py-1 rounded-lg transition-all ${
                isInProgress
                  ? 'bg-orange-100 text-orange-600 hover:bg-orange-200 font-semibold'
                  : 'text-stone-400 hover:text-blue-500 hover:bg-blue-50'
              }`}>
              {isInProgress ? '점수입력' : '✏'}
            </button>
          )}
          {onMoveUp && (
            <button onClick={onMoveUp} className="text-stone-400 hover:text-stone-700 px-1 text-base leading-none" title="위로">▲</button>
          )}
          {onMoveDown && (
            <button onClick={onMoveDown} className="text-stone-400 hover:text-stone-700 px-1 text-base leading-none" title="아래로">▼</button>
          )}
          {onSetPending && (
            <button onClick={onSetPending}
              className="text-xs bg-orange-100 text-orange-700 hover:bg-orange-200 px-2 py-1 rounded-lg font-semibold"
              title="대기 상태로 되돌리기">
              ⏸ 대기로
            </button>
          )}
          {onAssign && (
            <button onClick={() => (onPlace ? onPlace() : setShowMove(!showMove))}
              className="text-xs text-stone-400 hover:text-blue-600 hover:bg-blue-50 px-2 py-1 rounded-lg transition-all"
              title="코트·순서 지정/해제">
              📍
            </button>
          )}
        </div>
      </div>
      <div className="space-y-0.5">
        <div className={`text-sm font-semibold leading-tight ${
          m.winner_team_id === m.team_a_id ? 'text-green-700' : 'text-stone-800'
        }`}>
          {m.team_a_name || 'TBD'}
          {showLineup && lineupMark(m.lineup_a)}
        </div>
        <div className="text-[10px] text-stone-300">vs</div>
        <div className={`text-sm font-semibold leading-tight ${
          m.winner_team_id === m.team_b_id ? 'text-green-700' : 'text-stone-800'
        }`}>
          {m.team_b_name || 'TBD'}
          {showLineup && lineupMark(m.lineup_b)}
        </div>
      </div>
      {isInProgress && m.score && (
        <div className="mt-2 text-right text-base font-bold text-red-600">{m.score}</div>
      )}
      {conflicts && conflicts.length > 0 && (
        <div className="mt-2 px-2 py-1.5 rounded-lg bg-red-100 text-red-700 text-xs leading-snug">
          ⚠️ 선수 중복: {describeConflicts(conflicts)}
        </div>
      )}

      {/* 코트 이동/해제 드롭다운 */}
      {showMove && onAssign && (
        <div className="mt-2 pt-2 border-t border-stone-100 flex items-center gap-2" onClick={e => e.stopPropagation()}>
          <select
            defaultValue={m.court || ''}
            onChange={e => {
              const val = e.target.value
              if (val !== m.court) { onAssign(val || null); setShowMove(false) }
            }}
            className="flex-1 border rounded-lg px-2 py-1.5 text-sm">
            <option value="">(해제)</option>
            {courts.map(c => (
              <option key={c} value={c}>{c}{c === m.court ? ' (현재)' : ''}</option>
            ))}
          </select>
          <button onClick={() => setShowMove(false)}
            className="text-xs text-stone-400 px-2 py-1.5">취소</button>
        </div>
      )}
    </div>
  )
}

// ── 미배정 경기용 코트 선택 Row
function CourtAssignRow({ m, courts, onAssign }: {
  m: VenueMatch
  courts: string[]
  onAssign: (court: string) => void
}) {
  const [selected, setSelected] = useState('')
  const rLabel = roundLabelKR(m.round)
  const roundText = m.group_label ? `${rLabel} ${m.group_label}` : rLabel
  return (
    <div className="bg-white rounded-lg border border-amber-200 p-3">
      <div className="flex items-center gap-1.5 mb-2 flex-wrap">
        <span className="text-xs font-mono text-stone-400 flex-shrink-0">#{m.match_num}</span>
        {m.is_team_tie && (
          <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-blue-600 text-white">단체</span>
        )}
        <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${m.is_team_tie ? 'bg-blue-100 text-blue-700' : 'bg-stone-100 text-stone-600'}`}>
          {m.division_name || '-'}
        </span>
        <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${m.is_team_tie ? 'bg-blue-50 text-blue-600' : 'bg-amber-50 text-amber-700'}`}>
          {roundText}
        </span>
      </div>
      <div className="text-sm font-semibold leading-tight mb-2">
        {m.team_a_name || 'TBD'}
        <span className="text-stone-300 font-normal mx-1">vs</span>
        {m.team_b_name || 'TBD'}
      </div>
      <div className="flex gap-2">
        <select value={selected} onChange={e => setSelected(e.target.value)}
          className="flex-1 border rounded-lg px-2 py-1.5 text-sm">
          <option value="">코트 선택...</option>
          {courts.map(c => <option key={c} value={c}>{c}</option>)}
        </select>
        <button disabled={!selected}
          onClick={() => { onAssign(selected); setSelected('') }}
          className="bg-green-600 hover:bg-green-700 disabled:opacity-40 text-white text-xs px-3 py-1.5 rounded-lg font-bold whitespace-nowrap">
          배정
        </button>
      </div>
    </div>
  )
}

// ── 완료 경기 접기
function FinishedSection({ items, onScore }: {
  items: VenueMatch[]
  onScore?: (m: VenueMatch) => void   // 없으면 수정 버튼 숨김 (끝난 경기 정정은 마스터 PIN)
}) {
  const [open, setOpen] = useState(false)
  return (
    <div className="border-t border-stone-100 pt-1.5 mt-0.5">
      <button onClick={() => setOpen(!open)}
        className="w-full text-left text-xs text-stone-400 hover:text-stone-600 px-1 py-1 flex items-center gap-1.5 transition-all">
        <span className="text-[10px]">{open ? '▼' : '▶'}</span>
        <span>완료 {items.length}경기</span>
        <div className="flex-1 h-px bg-stone-100 ml-1" />
      </button>
      {open && (
        <div className="space-y-1 mt-1">
          {items.map(m => (
            <div key={m.id}
              className="rounded-lg border border-stone-100 bg-stone-50 px-3 py-2 flex items-center justify-between gap-2">
              <div className="min-w-0 flex-1">
                <div className="text-xs text-stone-400 line-through leading-tight">
                  {m.team_a_name} vs {m.team_b_name}
                </div>
                {m.score && (
                  <div className="text-xs font-bold text-stone-500 mt-0.5">{m.score}</div>
                )}
              </div>
              <div className="flex items-center gap-1.5 flex-shrink-0">
                <span className="text-[10px] font-mono text-stone-300">#{m.court_order}</span>
                {!m.is_team_tie && onScore && (
                  <button onClick={() => onScore(m)}
                    className="text-[10px] text-stone-300 hover:text-amber-500 px-1 transition-all">
                    수정
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}