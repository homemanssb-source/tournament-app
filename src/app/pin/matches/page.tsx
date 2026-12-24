'use client'
import React from 'react'
import { ifVisible } from '@/lib/polling'
import { useState, useEffect, useCallback, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { supabase } from '@/lib/supabase'
import { usePushSubscription } from '@/hooks/usePushSubscription'
import PushHelp, { usePushEnv } from '@/components/PushHelp'
import { fillSlotsIfGroupComplete, groupPlaceholders } from '@/lib/tournament'
import Icon from '@/components/Icon'
import Link from 'next/link'
import { setEventsPrefill } from '@/components/MyPinFab'

interface PinMatch {
  id: string; match_num: string; stage: string; round: string
  court: string | null; court_order: number | null
  status: string; score: string | null; locked_by_participant: boolean
  team_a_name: string; team_b_name: string
  team_a_id: string; team_b_id: string
  winner_team_id?: string | null
  my_side: 'A' | 'B'; division_name: string; division_id: string; group_label: string | null
  match_date?: string | null; slot?: number | null
}

interface FinalsMatch {
  id: string; round: string; slot: number | null
  division_id: string; team_a_name: string | null; team_b_name: string | null
  team_a_id: string | null; team_b_id: string | null
  winner_team_id: string | null; status: string
}

interface CourtQueueMatch {
  id: string; court_order: number; status: string
  team_a_name: string; team_b_name: string; division_name: string; division_id: string
  group_label?: string | null; team_a_id?: string | null; team_b_id?: string | null; slot?: number | null   // 3팀 조 자리표시용
}

interface InAppNotif {
  id: number
  title: string
  body: string
}

const ROUND_ORDER: Record<string, number> = {
  group: 0, GROUP: 0,
  R32: 1, R16: 2, QF: 3, SF: 4, F: 5,
  '본선32강': 1, '본선16강': 1, '16강': 2, '8강': 3, '4강': 4, '결승': 5,
}
const ROUND_LABEL: Record<string, string> = {
  group: '예선', GROUP: '예선',
  R32: '32강', R16: '16강', QF: '8강', SF: '4강', F: '결승',
  '본선32강': '32강', '본선16강': '16강', '16강': '16강', '8강': '8강', '4강': '4강', '결승': '결승',
}

const MAX_ERRORS = 3

export default function PinMatchesPage() {
  const router = useRouter()
  const [session, setSession]     = useState<any>(null)
  const [matches, setMatches]     = useState<PinMatch[]>([])
  const [courtQueues, setCourtQueues] = useState<Map<string, CourtQueueMatch[]>>(new Map())
  // 당일 첫 경기 시작 시각 (경기장 start_time → 없으면 대회 start_time). 코트에 시작된 경기가 없을 때 첫 경기에만 표시
  const [firstStart, setFirstStart] = useState<{ byVenue: Record<string, string>; event: string }>({ byVenue: {}, event: '' })
  const firstStartFor = (court: string | null): string => {
    if (!court) return ''
    const venue = court.includes('-') ? court.split('-').slice(0, -1).join('-') : court
    return firstStart.byVenue[venue] || firstStart.event
  }
  // 3팀 조 자리표시: 같은 코트 대기열에 조의 3경기가 다 있으므로 여기서 계산 (첫 경기 전엔 승자/패자 자리표시)
  const queuePlaceholders = groupPlaceholders(Array.from(courtQueues.values()).flat() as any)
  const decoQueue = (q: CourtQueueMatch): CourtQueueMatch => {
    const ph = queuePlaceholders[q.id]; if (!ph) return q
    return { ...q, team_a_name: ph.a ?? q.team_a_name, team_b_name: ph.b ?? q.team_b_name }
  }
  const [loading, setLoading]     = useState(true)   // 최초 진입 시만 true, loadData finally에서 항상 해제
  const [msg, setMsg]             = useState('')

  const [finalsMatches, setFinalsMatches] = useState<FinalsMatch[]>([])
  const [loserScores, setLoserScores] = useState<Record<string, string>>({})
  const [submitting, setSubmitting] = useState<string | null>(null)
  // 타이브레이크 기준: 5=동호인(5-5,최대 6:5) / 6=엘리트(6-6,7:5·7:6). 이벤트별 설정.
  const [tiebreakAt, setTiebreakAt] = useState(5)

  const [notifAllowed, setNotifAllowed]     = useState(false)
  const [notifRequested, setNotifRequested] = useState(false)
  const pushEnv = usePushEnv()
  const notifAllowedRef = useRef(false)  // ✅ loadData 재생성 없이 최신값 참조
  const loadDataRef = useRef<((s: any) => Promise<void>) | null>(null)  // ✅ 인터벌에서 최신 loadData 참조
  const prevWaitRef = useRef<Map<string, number>>(new Map())
  const errorCountRef = useRef(0)
  const reloginInFlightRef = useRef(false)  // ✅ 자동 재로그인 중복 방지

  const [inAppNotifs, setInAppNotifs] = useState<InAppNotif[]>([])
  const notifIdRef = useRef(0)

  const { autoResubscribe, subscribeWithPin } = usePushSubscription()

  const showInAppNotif = useCallback((title: string, body: string) => {
    const id = ++notifIdRef.current
    setInAppNotifs(prev => [...prev, { id, title, body }])
    if ('vibrate' in navigator) navigator.vibrate([200, 100, 200])
    setTimeout(() => {
      setInAppNotifs(prev => prev.filter(n => n.id !== id))
    }, 5000)
  }, [])

  useEffect(() => {
    let raw = sessionStorage.getItem('pin_session')
    if (!raw) {
      const lsRaw = localStorage.getItem('pin_session')
      if (lsRaw) {
        try {
          const parsed = JSON.parse(lsRaw)
          if (parsed._savedAt && Date.now() - parsed._savedAt < 12 * 60 * 60 * 1000) {
            raw = lsRaw
            sessionStorage.setItem('pin_session', lsRaw)
          } else {
            localStorage.removeItem('pin_session')
          }
        } catch {
          localStorage.removeItem('pin_session')
        }
      }
    }
    if (!raw) { router.replace('/pin'); return }
    const s = JSON.parse(raw)
    setSession(s)
    loadData(s)
    // 이벤트의 타이브레이크 기준 로드 (컬럼 없으면 기본 5 유지)
    if (s.event_id) {
      supabase.from('events').select('tiebreak_at').eq('id', s.event_id).single()
        .then(({ data }) => { if (data?.tiebreak_at) setTiebreakAt(data.tiebreak_at) })
    }
    if ('Notification' in window) {
      const perm = Notification.permission
      const allowed = perm === 'granted'
      setNotifAllowed(allowed)
      notifAllowedRef.current = allowed
      setNotifRequested(perm !== 'default')
    }
    autoResubscribe()
  }, [])

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return
    const handler = (event: MessageEvent) => {
      if (event.data?.type === 'PUSH_NOTIFICATION') {
        showInAppNotif(event.data.title, event.data.body)
      }
    }
    navigator.serviceWorker.addEventListener('message', handler)
    return () => navigator.serviceWorker.removeEventListener('message', handler)
  }, [showInAppNotif])

  // ✅ 세션 관련 저장소 완전 삭제 — localStorage까지 지워야 /pin ↔ /pin/matches 무한 복원 루프가 안 생김
  function clearPinSession() {
    sessionStorage.removeItem('pin_session')
    sessionStorage.removeItem('venue_pin')
    sessionStorage.removeItem('pin_event_id')
    localStorage.removeItem('pin_session')
    localStorage.removeItem('venue_pin')
    localStorage.removeItem('pin_event_id')
  }

  // ✅ [FIX] DB의 pin_sessions는 일정 시간 후 만료되는데 클라이언트 캐시는 12시간 유지되어
  //    대회 중반에 "내 경기 없음"이 되는 버그 → 보관해둔 PIN으로 조용히 재로그인 시도
  const trySilentRelogin = useCallback(async (s: any): Promise<boolean> => {
    if (reloginInFlightRef.current) return false
    reloginInFlightRef.current = true
    try {
      const pin = sessionStorage.getItem('venue_pin') || localStorage.getItem('venue_pin') || ''
      const eventId = s?.event_id || sessionStorage.getItem('pin_event_id') || localStorage.getItem('pin_event_id') || ''
      if (!pin || !eventId) return false

      const { data, error } = await supabase.rpc('rpc_pin_login', {
        p_pin_code: pin, p_event_id: eventId,
      })
      if (error || !data?.token) return false

      const sessionData = { ...data, _savedAt: Date.now() }
      sessionStorage.setItem('pin_session', JSON.stringify(sessionData))
      localStorage.setItem('pin_session', JSON.stringify(sessionData))
      errorCountRef.current = 0
      setSession(sessionData)              // 인터벌도 새 세션으로 재설정됨
      loadDataRef.current?.(sessionData)   // 즉시 목록 다시 로드
      console.info('[PIN] 세션 만료 → 자동 재로그인 성공')
      return true
    } catch {
      return false
    } finally {
      reloginInFlightRef.current = false
    }
  }, [])

  const loadData = useCallback(async (s: any) => {
    try {
      const { data, error } = await supabase.rpc('rpc_pin_list_matches', { p_token: s.token })

      if (error) {
        const msg = error.message || ''
        // ✅ RPC가 던지는 한글 세션만료 메시지도 인증 에러로 처리 (기존엔 영문 JWT 에러만 잡아서 누락됨)
        const isSessionExpired =
          msg.includes('세션이 만료') || msg.includes('유효하지 않')
        const isAuthError =
          error.code === 'PGRST301' ||
          error.code === '42501' ||
          msg.includes('JWT') ||
          msg.includes('invalid token')

        if (isSessionExpired) {
          const ok = await trySilentRelogin(s)
          if (!ok) {
            clearPinSession()
            router.replace('/pin')
          }
          return
        }

        if (isAuthError) {
          clearPinSession()
          router.replace('/pin')
          return
        }

        errorCountRef.current += 1
        console.warn(`[PIN] loadData error (${errorCountRef.current}/${MAX_ERRORS}):`, msg)

        if (errorCountRef.current >= MAX_ERRORS) {
          clearPinSession()
          router.replace('/pin')
        }
        return
      }

      errorCountRef.current = 0

      let myMatches: PinMatch[] = data.matches || []

      // ✅ [FIX] RPC가 16강/8강/4강/결승 등 본선 라운드를 누락하는 버그 우회
      //    → 같은 PIN을 공유하는 모든 팀(부서별 중복 등록 케이스) 수집
      //    → v_matches_with_teams에서 본선(stage=FINALS) 매치 직접 보완 조회
      //    내 team_id가 a/b 어느 쪽인지에 따라 my_side 계산
      if (s.event_id) {
        try {
          // 1) 같은 PIN을 공유하는 모든 팀 id 수집
          //    sessionStorage의 venue_pin이 있으면 그것 기준, 없으면 session.team_id로 폴백
          //    (PIN 은 외부에서 조회 불가 — 서버가 돌려준 같은 PIN 팀 목록 사용)
          let myTeamIds: string[] = Array.isArray(data.team_ids) ? data.team_ids : []
          if (myTeamIds.length === 0 && s.team_id) myTeamIds = [s.team_id]

          if (myTeamIds.length > 0) {
            const idList = myTeamIds.join(',')
            const { data: finalsExtra } = await supabase
              .from('v_matches_with_teams')
              .select('id,match_num,stage,round,court,court_order,status,score,locked_by_participant,team_a_name,team_b_name,team_a_id,team_b_id,division_name,division_id,group_label,match_date,slot')
              .eq('event_id', s.event_id)
              .eq('stage', 'FINALS')
              .or(`team_a_id.in.(${idList}),team_b_id.in.(${idList})`)
              .neq('score', 'BYE')
              .not('team_a_id', 'is', null)
              .not('team_b_id', 'is', null)

            if (Array.isArray(finalsExtra) && finalsExtra.length > 0) {
              const idSet = new Set(myTeamIds)
              const existingIds = new Set(myMatches.map((m: any) => m.id))
              const supplement = (finalsExtra as any[])
                .filter(m => !existingIds.has(m.id))
                .map(m => ({
                  ...m,
                  my_side: idSet.has(m.team_a_id) ? 'A' : 'B',
                }))
              if (supplement.length > 0) myMatches = [...myMatches, ...supplement] as PinMatch[]
            }
          }
        } catch (e) {
          console.warn('[PIN] finals 보완 조회 실패:', e)
        }
      }

      // ✅ 끝난 경기 승패는 승자 기록으로 판단 — 점수는 "승자:패자" 순서로 저장되므로 숫자 위치로는 알 수 없음
      const doneIds = myMatches.filter(m => m.status === 'FINISHED').map(m => m.id).filter(Boolean)
      if (doneIds.length > 0) {
        try {
          const { data: winners } = await supabase
            .from('v_matches_with_teams')
            .select('id, winner_team_id')
            .in('id', doneIds)
          if (Array.isArray(winners)) {
            const winMap = new Map(winners.map((w: any) => [w.id, w.winner_team_id]))
            myMatches = myMatches.map(m => winMap.has(m.id) ? { ...m, winner_team_id: winMap.get(m.id) } : m)
          }
        } catch (e) {
          console.warn('[PIN] 승자 조회 실패:', e)
        }
      }

      setMatches(myMatches)

      const courts = [...new Set(myMatches.map(m => m.court).filter(Boolean))] as string[]
      const queueMap = new Map<string, CourtQueueMatch[]>()

      if (courts.length > 0) {
        // 내 경기 ID로 match_date 조회 (RPC가 match_date를 반환 안 하므로)
        const myMatchIds = myMatches.map(m => m.id).filter(Boolean)
        const { data: myMatchDates } = myMatchIds.length > 0
          ? await supabase
              .from('v_matches_with_teams')
              .select('id, court, match_date')
              .in('id', myMatchIds)
          : { data: [] }

        // 코트별로 내 경기의 match_date 매핑
        const courtDateMap: Record<string, string> = {}
        for (const m of (myMatchDates || [])) {
          if (m.court && m.match_date) courtDateMap[m.court] = m.match_date
        }

        // 코트별로 해당 날짜 경기만 조회
        const queueResults = await Promise.all(
          courts.map(async (court) => {
            const myCourtDate = courtDateMap[court]
            let q = supabase
              .from('v_matches_with_teams')
              .select('id, court, court_order, status, score, team_a_name, team_b_name, division_name, division_id, match_date, group_label, team_a_id, team_b_id, slot')
              .eq('event_id', s.event_id)
              .eq('court', court)
              .order('court_order')
            if (myCourtDate) q = q.eq('match_date', myCourtDate)
            const { data } = await q
            return { court, matches: (data || []).filter((m: any) => m.score !== 'BYE') }
          })
        )

        const allMatches: any[] = []
        for (const { court, matches } of queueResults) {
          const sorted = [...matches].sort((a: any, b: any) => (a.court_order || 0) - (b.court_order || 0))
          queueMap.set(court, sorted as CourtQueueMatch[])
          allMatches.push(...matches)
        }

        for (const m of myMatches) {
          if (!m.court) continue
          const queue   = queueMap.get(m.court) || []
          const liveIdx = queue.findIndex(q => q.status === 'IN_PROGRESS')
          const pendIdx = queue.findIndex(q => q.status === 'PENDING')
          const curIdx  = liveIdx >= 0 ? liveIdx : pendIdx
          const myIdx   = queue.findIndex(q => q.id === m.id)
          const remaining = curIdx >= 0 && myIdx >= 0 ? Math.max(0, myIdx - curIdx) : 0

          if (notifAllowedRef.current && remaining === 1) {
            const prev = prevWaitRef.current.get(m.court) ?? 99
            if (prev > 1) {
              showInAppNotif('🎾 준비하세요!', `${m.court}에서 다음 경기로 이동해주세요.`)
              sendBrowserNotif(m.court)
            }
          }
          if (m.court) prevWaitRef.current.set(m.court, remaining)
        }
      }

      setCourtQueues(queueMap)

      if (s.event_id && courts.length > 0) {
        try {
          const [{ data: vs }, { data: ev }] = await Promise.all([
            supabase.from('venues').select('short_name, name, start_time').eq('event_id', s.event_id),
            supabase.from('events').select('start_time').eq('id', s.event_id).maybeSingle(),
          ])
          const byVenue: Record<string, string> = {}
          for (const v of (vs || []) as any[]) if (v.start_time) byVenue[v.short_name || v.name] = String(v.start_time).slice(0, 5)
          setFirstStart({ byVenue, event: (ev as any)?.start_time ? String((ev as any).start_time).slice(0, 5) : '' })
        } catch { /* 표시용이므로 실패해도 무시 */ }
      }

      const eventId = s.event_id
      if (eventId) {
        const [{ data: rawFinals }, { data: viewData }] = await Promise.all([
          supabase.from('matches')
            .select('id, round, slot, division_id, team_a_id, team_b_id, winner_team_id, status')
            .eq('event_id', eventId).eq('stage', 'FINALS')
            .order('slot', { ascending: true, nullsFirst: true }),
          supabase.from('v_matches_with_teams')
            .select('team_a_id, team_b_id, team_a_name, team_b_name')
            .eq('event_id', eventId).eq('stage', 'FINALS')
            .not('team_a_name', 'is', null),
        ])
        const tMap: Record<string, string> = {}
        ;(viewData || []).forEach((m: any) => {
          if (m.team_a_id && m.team_a_name) tMap[m.team_a_id] = m.team_a_name
          if (m.team_b_id && m.team_b_name) tMap[m.team_b_id] = m.team_b_name
        })
        setFinalsMatches((rawFinals || []).map((m: any) => ({
          ...m,
          team_a_name: m.team_a_id ? (tMap[m.team_a_id] || null) : null,
          team_b_name: m.team_b_id ? (tMap[m.team_b_id] || null) : null,
        })) as FinalsMatch[])
      }
    } catch (err) {
      // 예외 발생 시에도 로딩 해제 (네트워크 오류 등)
      console.warn('[PIN] loadData 예외:', err)
    } finally {
      // ✅ 에러/예외/정상 모든 경우에 반드시 로딩 해제
      setLoading(false)
    }
  }, [showInAppNotif, trySilentRelogin])  // ✅ notifAllowed는 ref로 관리하므로 의존성 제거

  // ✅ loadData가 재생성될 때마다 ref 업데이트 (loadData 선언 이후에 위치해야 함)
  useEffect(() => {
    loadDataRef.current = loadData
  }, [loadData])

  useEffect(() => {
    if (!session) return
    // ✅ ref를 통해 항상 최신 loadData 호출 → 클로저 문제 해결
    const iv = setInterval(ifVisible(() => loadDataRef.current?.(session)), 15000)
    return () => clearInterval(iv)
  }, [session])

  function sendBrowserNotif(court: string) {
    if (!('Notification' in window) || Notification.permission !== 'granted') return
    // ✅ Android Chrome은 페이지 컨텍스트의 new Notification()을 지원하지 않아 throw됨
    //    → Service Worker 경유(showNotification)로 표시, 실패 시 데스크톱용 폴백
    const title = '🎾 준비하세요!'
    const options = {
      body: `${court}에서 다음 경기로 이동해주세요.`,
      icon: '/icon-192x192.png',
      tag: `court-${court}`,
    }
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.ready
        .then(reg => reg.showNotification(title, options))
        .catch(() => { try { new Notification(title, options) } catch {} })
    } else {
      try { new Notification(title, options) } catch {}
    }
  }

  async function requestNotification() {
    setNotifRequested(true)
    if (!('Notification' in window)) { alert('이 브라우저는 알림을 지원하지 않습니다.'); return }
    try {
      const perm = await Notification.requestPermission()
      const granted = perm === 'granted'
      setNotifAllowed(granted)
      notifAllowedRef.current = granted
      if (perm === 'granted') {
        showInAppNotif('🎾 알림 활성화', '경기 알림이 설정되었습니다.')
        // ✅ PIN만 사용 — session.token은 PIN이 아니므로 폴백에서 제거
        //    (토큰을 PIN으로 보내면 서버 404 → 구독 등록 실패)
        const pin = sessionStorage.getItem('venue_pin') || localStorage.getItem('venue_pin') || ''
        if (pin) await subscribeWithPin(pin, { mode: 'individual', eventId: session?.event_id })
        else autoResubscribe()
      } else if (perm === 'denied') {
        alert('알림이 차단되어 있습니다.\n브라우저 설정에서 알림 허용으로 변경해주세요.')
      }
    } catch { setNotifAllowed(false) }
  }

  // ============================================================
  // ✅ 점수 제출 후 조별 완료 체크 → 본선 슬롯 자동 채우기
  //    공용 헬퍼로 추출 (운영자 courts 화면과 동일 로직 공유)
  // ============================================================
  async function tryFillTournamentSlots(match: PinMatch) {
    await fillSlotsIfGroupComplete(session?.event_id, match)
  }

  async function submitScore(matchId: string, match: PinMatch) {
    if (submitting) return  // ✅ 연타/Enter 중복 제출 방지
    // ✅ 본인 팀이 항상 승자 — my_side 직접 사용
    const winner = match.my_side
    const loser  = loserScores[matchId]?.trim()
    if (!loser)  { setMsg('상대팀 점수를 입력해주세요. (예: 4)'); return }
    if (!/^\d+$/.test(loser)) { setMsg('숫자만 입력해주세요.'); return }
    const loserN = parseInt(loser)
    // ✅ 이벤트 타이브레이크 기준별 승자 점수
    //    엘리트(6-6): 패자 0~6 → 5·6이면 승자 7 (7:5·7:6), 그 외 6
    //    동호인(5-5): 패자 0~5 → 승자 항상 6 (최대 6:5)
    const maxLoser = tiebreakAt === 6 ? 6 : 5
    if (loserN > maxLoser) { setMsg(`패자 점수는 ${maxLoser}점 이하여야 합니다.`); return }
    const winScore = tiebreakAt === 6 ? (loserN >= 5 ? 7 : 6) : 6
    const score = winner === 'A' ? `${winScore}:${loser}` : `${loser}:${winScore}`
    // ✅ 저장 전 확인 — 어느 경기에 넣는지(라운드·상대) 보여 줌 (앞 경기 점수를 다음 경기에 한 번 더 넣는 실수 방지)
    const oppName = (winner === 'A' ? match.team_b_name : match.team_a_name) || '상대 미정'
    const roundName = match.group_label ? `예선 ${match.group_label}` : (ROUND_LABEL[match.round] || match.round)
    if (!window.confirm(`${match.division_name} ${roundName}
상대: ${oppName}

우리 팀 ${winScore} : ${loser} 승리로 저장할까요?

방금 끝난 경기가 맞는지 확인해 주세요.`)) return
    setSubmitting(matchId); setMsg('')

    const { error } = await supabase.rpc('rpc_pin_submit_score', {
      p_token: session.token, p_match_id: matchId, p_score: score,
    })
    setSubmitting(null)
    if (error) { setMsg('❌ ' + error.message); return }
    setMsg('✅ 점수가 제출되었습니다!')

    // ✅ 본선 TBD 슬롯 자동 채우기 시도 (조별 경기인 경우)
    await tryFillTournamentSlots(match)

    // ✅ 점수 제출 후 다음 대기팀에게 Web Push 발송
    if (match.court) {
      fetch('/api/notify/court', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          event_id: session.event_id,
          pin_token: session.token,           // 알림 API 호출자 확인용
          court: match.court,
          finished_match_id: matchId,        // 방금 끝난 경기 ID (다음 순서 찾기용)
          match_date: match.match_date || null, // 날짜 필터용
          trigger: 'finished',
        }),
      }).catch(() => {})
    }

    loadData(session)
  }

  function handleLogout() {
    clearPinSession()
    router.replace('/pin')
  }

  function NotifButton() {
    const base = 'shrink-0 min-h-[40px] px-3 rounded-full text-[13.5px] font-bold inline-flex items-center gap-[5px]'
    if (notifAllowed) {
      return (
        <button
          onClick={() => { autoResubscribe(); showInAppNotif('알림 테스트', '알림이 정상적으로 동작하고 있습니다.') }}
          className={`${base} bg-white/15 text-white`}
          title="알림 확인"
        >
          <Icon name="bell" size={16} />알림 확인
        </button>
      )
    }
    if (notifRequested && !notifAllowed) {
      return (
        <button
          onClick={() => alert('알림이 차단되어 있습니다.\n브라우저 설정 → 알림 허용으로 변경해주세요.')}
          className={`${base} bg-live text-white`}
        >
          <Icon name="bellOff" size={16} />알림 차단됨
        </button>
      )
    }
    return (
      <button onClick={requestNotification} className={`${base} bg-ball text-ink`}>
        <Icon name="bell" size={16} />알림 허용
      </button>
    )
  }

  const byRound = matches.reduce<Record<string, PinMatch[]>>((acc, m) => {
    const key = m.round || 'group'
    if (!acc[key]) acc[key] = []
    acc[key].push(m)
    return acc
  }, {})
  const sortedRounds = Object.keys(byRound).sort((a, b) => (ROUND_ORDER[a] ?? 9) - (ROUND_ORDER[b] ?? 9))

  // 상단 헤더: 본인 이름 + 부서별 파트너 추출
  // team_name 형식: "신승배/홍길동" — '/' 앞이 본인(player1), 뒤가 파트너
  const divPartners: { division: string; partner: string }[] = []
  const seenDivs = new Set<string>()
  let myName = session?.team_name || ''
  for (const m of matches) {
    const teamName = m.my_side === 'A' ? m.team_a_name : m.team_b_name
    if (!teamName || seenDivs.has(m.division_id)) continue
    seenDivs.add(m.division_id)
    const parts = teamName.split('/')
    if (parts.length >= 2) {
      myName = parts[0].trim()           // 첫 번째 경기 기준 본인 이름 확정
      const partner = parts.slice(1).join('/').trim()
      divPartners.push({ division: m.division_name, partner })
    } else {
      divPartners.push({ division: m.division_name, partner: '' })
    }
  }

  // '내 부서 대진표 보기' — 부서마다 하나. 남은 경기가 없어 부서를 모르면 이름 검색만 걸어서 연다
  const searchName = (myName || '').replace(/\(.*?\)/g, '').trim()
  const myDivs: { id: string; name: string }[] = []
  for (const m of matches) if (m.division_id && !myDivs.some(d => d.id === m.division_id)) myDivs.push({ id: m.division_id, name: m.division_name })
  const bracketLinks = !session?.event_id ? []
    : myDivs.length > 0
      ? myDivs.map(d => ({ key: d.id, href: `/events/${session.event_id}?from=pin&div=${d.id}`, label: myDivs.length > 1 ? `${d.name} 대진표 보기` : '내 부서 대진표 보기' }))
      : [{ key: 'all', href: `/events/${session.event_id}?from=pin`, label: '대진표 보기' }]

  return (
    <div className="min-h-screen bg-page text-body">
      {/* 인앱 알림 배너 */}
      <div className="fixed top-0 left-0 right-0 z-50 pointer-events-none">
        <div className="max-w-2xl mx-auto px-4 pt-2 space-y-2">
          {inAppNotifs.map(n => (
            <div key={n.id}
              className="pointer-events-auto bg-ink text-white rounded-[18px] shadow-2xl px-4 py-3 flex items-start gap-3 animate-slideDown">
              <span className="shrink-0 w-9 h-9 rounded-full bg-ball text-ink flex items-center justify-center"><Icon name="bell" size={18} /></span>
              <div className="flex-1 min-w-0">
                <div className="font-extrabold text-[15px]">{n.title}</div>
                <div className="text-[13.5px] text-white/80 mt-0.5">{n.body}</div>
              </div>
              <button
                onClick={() => setInAppNotifs(prev => prev.filter(x => x.id !== n.id))}
                aria-label="닫기"
                className="text-white/70 shrink-0 w-8 h-8 flex items-center justify-center">
                <Icon name="close" size={18} />
              </button>
            </div>
          ))}
        </div>
      </div>

      <header className="bg-ink text-white sticky top-0 z-10">
        <div className="max-w-2xl mx-auto pl-4 pr-3 py-3 flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="font-extrabold text-lg tracking-tight leading-tight">{myName || session?.team_name}</div>
            {divPartners.length > 0 ? (
              <div className="flex flex-wrap gap-x-3 gap-y-0.5 mt-0.5">
                {divPartners.map(({ division, partner }) => (
                  <span key={division} className="text-[13.5px] text-white/75">
                    {division}
                    {partner ? <span className="text-white"> · {partner}</span> : null}
                  </span>
                ))}
              </div>
            ) : (
              <div className="text-[13.5px] text-white/75">{session?.division} · 내 경기</div>
            )}
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <NotifButton />
            <button onClick={handleLogout} className="min-h-[40px] px-1.5 text-[13.5px] font-bold text-white/70">로그아웃</button>
          </div>
        </div>
      </header>

      <main className="max-w-2xl mx-auto px-4 pt-3.5 pb-8">
        {/* 알림이 꺼져 있으면 눈에 띄게 안내 — 켤 수 없는 폰이면 방법을 알려줌 */}
        {!notifAllowed && pushEnv && (
          pushEnv === 'ok' ? (
            <div className="mb-3 flex items-center gap-[11px] rounded-[18px] bg-waitSoft pl-3.5 pr-3 py-3">
              <div className="flex-1 min-w-0">
                <p className="font-extrabold text-[15px] text-[#7a4508]">코트 차례 알림이 꺼져 있어요</p>
                <p className="text-[13.5px] text-[#8a5a1c]">켜 두면 내 경기 차례·코트 변경 때 앱이 꺼져 있어도 알림이 와요.</p>
              </div>
              <button onClick={requestNotification}
                className="press shrink-0 min-h-[42px] px-3.5 rounded-full bg-ink text-white text-sm font-extrabold">
                알림 켜기
              </button>
            </div>
          ) : (
            <div className="mb-3"><PushHelp env={pushEnv} /></div>
          )
        )}
        {!loading && bracketLinks.length > 0 && (
          <div className="mb-3 space-y-1.5">
            {bracketLinks.map(b => (
              <Link key={b.key} href={b.href} onClick={() => setEventsPrefill(searchName)}
                className="press w-full min-h-[50px] px-4 rounded-[18px] bg-white text-ink text-[15.5px] font-extrabold flex items-center gap-2">
                <Icon name="bracket" size={19} />
                <span className="flex-1 min-w-0 truncate">{b.label}</span>
                <Icon name="chevron" size={17} className="text-faint" />
              </Link>
            ))}
          </div>
        )}
        {msg && (
          <div className={`mb-3 px-4 py-3 rounded-2xl text-[15px] font-bold ${
            msg.startsWith('✅') ? 'bg-soft2 text-ink' : 'bg-liveSoft text-live'
          }`}>
            {msg.replace(/^[✅❌]\s*/, '')}
          </div>
        )}

        {loading ? (
          <div className="text-center py-16 text-faint">불러오는 중...</div>
        ) : matches.length === 0 ? (
          <div className="text-center py-16">
            <span className="mx-auto w-16 h-16 rounded-full bg-soft2 text-ink flex items-center justify-center"><Icon name="ball" size={30} /></span>
            <p className="mt-3 text-[17px] font-extrabold">예정된 경기가 없습니다</p>
            <p className="text-sub text-sm mt-1">모든 경기가 완료됐거나 아직 배정 전입니다</p>
          </div>
        ) : (
          <div className="space-y-5">
            {sortedRounds.map(round => (
              <section key={round}>
                <h2 className="mx-1 mb-2 text-[15px] font-extrabold text-sub">{ROUND_LABEL[round] || round}</h2>
                <div className="space-y-3">
                  {byRound[round].map(m => {
                    const isLive   = m.status === 'IN_PROGRESS'
                    const isDone   = m.status === 'FINISHED'
                    // ✅ 코트의 이번 차례: 운영자가 ▶(시작)을 안 눌러도, 그 코트에 진행중 경기가 없고
                    //    내 경기가 첫 번째 미완료 경기이며 양 팀이 정해졌으면 점수 입력 가능
                    const rawQueue = m.court ? courtQueues.get(m.court) || [] : []
                    const isCourtTurn = !isLive && !isDone && !!m.team_a_id && !!m.team_b_id
                      && !rawQueue.some(q => q.status === 'IN_PROGRESS')
                      && rawQueue.find(q => q.status !== 'FINISHED')?.id === m.id
                    // 상대가 아직 안 정해진 경기는 '진행 중'으로 표시돼 있어도 점수 입력칸을 열지 않음
                    const canInput = (isLive || isCourtTurn) && !m.locked_by_participant && !!m.team_a_id && !!m.team_b_id
                    const queue    = rawQueue.map(decoQueue)
                    const showQueue = !!m.court && queue.length > 0 && !isDone
                    const loser    = loserScores[m.id] || ''
                    // ✅ 내 팀은 항상 왼쪽 — 오른쪽에 있으면 "왼쪽(상대) 6 : 내 점수"로 읽혀 진 걸로 입력한다고 오해함
                    const oppSide: 'A' | 'B' = m.my_side === 'A' ? 'B' : 'A'
                    const myTeamName  = m.my_side === 'A' ? m.team_a_name : m.team_b_name
                    const oppTeamName = m.my_side === 'A' ? m.team_b_name : m.team_a_name
                    // 끝난 경기 점수도 내 팀 기준(내 점수 : 상대 점수)으로 — DB 값은 "승자:패자" 순서라 승자 기록으로 판단
                    const myTeamId = m.my_side === 'A' ? m.team_a_id : m.team_b_id
                    const iWon: boolean | null = m.winner_team_id ? m.winner_team_id === myTeamId : null
                    const myScoreText = orientScore(m.score, iWon)
                    const result = scoreResult(myScoreText, iWon)

                    return (
                      <div key={m.id} className={`bg-white rounded-[22px] overflow-hidden ${canInput ? 'ring-[2.5px] ring-live' : ''}`}>
                        {showQueue && (
                          <CourtQueue queue={queue} myMatchId={m.id} court={m.court!} myTeamName={myTeamName} />
                        )}

                        <div className="px-4 pt-[13px] pb-[15px]">
                          <div className="flex items-center gap-1.5 flex-wrap text-[13px] text-sub">
                            <span className="tnum">{m.match_num}</span>
                            <span className="px-[9px] py-[3px] rounded-full bg-page font-bold">{m.division_name}</span>
                            {m.group_label && <span>{m.group_label}</span>}
                            <span className="ml-auto flex items-center gap-1.5">
                              {isDone ? <span className={`${TAG} bg-soft2 text-ink`}>완료</span>
                                : isLive ? <span className={`${TAG} bg-liveSoft text-live`}>진행 중</span>
                                : isCourtTurn ? <span className={`${TAG} bg-waitSoft text-wait`}>이번 차례</span>
                                : null}
                              {!showQueue && (m.court ? (
                                <span className={`${TAG} bg-ink text-white`}><Icon name="pin" size={13} />{m.court}</span>
                              ) : (
                                <span className="text-faint">코트 미배정</span>
                              ))}
                            </span>
                          </div>

                          <div className="mt-3 grid grid-cols-[1fr_auto_1fr] items-center gap-2 text-center">
                            <PinTeamName name={myTeamName} isMy
                              finalsMatches={finalsMatches} matchId={m.id} abSlot={m.my_side} />
                            <div className="px-1">
                              {isDone && m.score ? (
                                <span className="tnum text-[22px] font-black">{myScoreText}</span>
                              ) : (
                                <span className="text-faint font-extrabold text-sm">VS</span>
                              )}
                            </div>
                            <PinTeamName name={oppTeamName} isMy={false}
                              finalsMatches={finalsMatches} matchId={m.id} abSlot={oppSide} />
                          </div>

                          {isDone && (
                            <div className="mt-[13px] flex items-center justify-center gap-2 px-3 py-3 rounded-[14px] bg-soft2 text-ink text-[15px] font-bold">
                              <Icon name="check" size={18} />
                              {m.locked_by_participant ? '점수 제출 완료' : '경기 완료'}
                              {result && <span className="tnum">· 내 팀 {myScoreText} {result}</span>}
                              {!result && <span>· 결과: {m.score || '-'}</span>}
                            </div>
                          )}

                          {canInput && (() => {
                            // ✅ 본인 팀이 항상 승자 — 승자 선택 버튼 없음
                            // ✅ 타이브레이크 기준별 내 점수 (엘리트 6-6: 5·6이면 7, 동호인 5-5: 항상 6)
                            const oppN = parseInt(loser || '0')
                            const maxOpp = tiebreakAt === 6 ? 6 : 5
                            const myScore = tiebreakAt === 6 ? (oppN >= 5 ? 7 : 6) : 6
                            return (
                              <div className="mt-3.5 bg-page rounded-[18px] p-3.5">
                                {/* 승자 고정 표시 */}
                                <div className="flex items-center justify-center gap-[7px] text-[15px] font-bold text-sub">
                                  <Icon name="trophy" size={18} className="text-accent shrink-0" />
                                  <span><b className="font-extrabold text-accent">{myTeamName}</b> 승리로 제출됩니다</span>
                                </div>
                                {/* 위 팀 이름 줄과 같은 자리: 왼쪽 = 내 팀, 오른쪽 = 상대팀 */}
                                <div className="mt-3 mb-1.5 grid grid-cols-[1fr_auto_1fr] items-end text-center">
                                  <div>
                                    <small className="block text-[13.5px] font-extrabold text-sub">내 팀</small>
                                    <span className="tnum block text-[38px] font-black leading-[1.1] text-accent">{myScore}</span>
                                  </div>
                                  <span className="text-[30px] font-black text-faint px-2.5 pb-1">:</span>
                                  <div>
                                    <small className="block text-[13.5px] font-extrabold text-sub">상대팀</small>
                                    <span className="tnum block text-[38px] font-black leading-[1.1] text-wait">{loser || '?'}</span>
                                  </div>
                                </div>
                                <p className="text-[13.5px] text-sub text-center">
                                  <b className="text-body">상대팀이 딴 게임 수</b>를 입력하세요 (0~{maxOpp})
                                  <span className="block">{tiebreakAt === 6 ? '6-6 타이브레이크(7:6)' : '5-5 타이브레이크(6:5)'}</span>
                                </p>
                                <div className="mt-3 flex gap-2">
                                  <input
                                    type="number" inputMode="numeric" min="0" max={maxOpp} placeholder={`상대 0~${maxOpp}`}
                                    aria-label="상대팀 점수"
                                    value={loser}
                                    onChange={e => {
                                      const v = e.target.value
                                      // 최대 패자 점수 초과 입력 차단
                                      if (v !== '' && parseInt(v) > maxOpp) return
                                      setLoserScores(prev => ({ ...prev, [m.id]: v }))
                                    }}
                                    onKeyDown={e => e.key === 'Enter' && submitScore(m.id, m)}
                                    onFocus={e => {
                                      // 모바일 키보드 올라올 때 해당 경기 카드가 뷰에 유지되도록
                                      setTimeout(() => e.target.scrollIntoView({ behavior: 'smooth', block: 'center' }), 300)
                                    }}
                                    className="tnum flex-1 min-w-0 h-[58px] bg-white border-2 border-wait rounded-2xl text-center text-[26px] font-extrabold outline-none placeholder:text-lg placeholder:font-bold placeholder:text-[#c3ccc6]"
                                  />
                                  <button
                                    onClick={() => submitScore(m.id, m)}
                                    disabled={submitting === m.id || !loser.trim()}
                                    className="press shrink-0 h-[58px] px-[26px] rounded-2xl bg-ink text-white text-[17px] font-extrabold disabled:opacity-40"
                                  >
                                    {submitting === m.id ? '...' : '제출'}
                                  </button>
                                </div>
                                <p className="mt-2.5 text-[13.5px] font-bold text-wait text-center">점수 제출 후 수정 불가</p>
                              </div>
                            )
                          })()}

                          {!isDone && !isLive && !isCourtTurn && (
                            <div className="mt-[13px] px-3 py-3 rounded-[14px] bg-page text-center text-sm text-sub">
                              {(() => {
                                // 내 경기가 이 코트의 첫 경기이고 아직 아무 경기도 시작되지 않았으면 시작 예정 시각 표시
                                const q = m.court ? courtQueues.get(m.court) || [] : []
                                const nothingStarted = q.length > 0 && q.every(x => x.status === 'PENDING')
                                const isFirst = q.length > 0 && q[0].id === m.id
                                const t = nothingStarted && isFirst ? firstStartFor(m.court) : ''
                                return t ? <span className="flex items-center justify-center gap-1.5 mb-1 text-[15px] font-extrabold text-ink"><Icon name="clock" size={16} />첫 경기 · {t} 시작 예정</span> : null
                              })()}
                              <b className="block mb-0.5 text-[15px] text-ink">경기 대기 중</b>
                              앞 경기가 끝나면 점수 입력이 열립니다{queuePlaceholders[m.id] && (() => { const ph = queuePlaceholders[m.id]; const meInFirst = m.my_side === 'A' ? !!ph.a : !!ph.b; return (
                                <span className="block mt-1 font-semibold text-wait">
                                  {meInFirst ? '앞 경기에서 이기면 바로 다음 경기, 지면 마지막 경기입니다' : '앞 경기 승자와 먼저, 패자와 나중에 붙습니다 (앞 경기 결과 후 확정)'}
                                </span>) })()}
                            </div>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              </section>
            ))}
          </div>
        )}
      </main>
    </div>
  )
}

const TAG = 'inline-flex items-center gap-1 text-[12.5px] font-extrabold px-[9px] py-[3px] rounded-full whitespace-nowrap'

// DB 점수는 "승자:패자" 순서(대진표 A:B 자리 순서가 아님) — 승자 기록으로 "내 점수:상대 점수"를 만든다.
// 내가 이겼으면 큰 수가 앞, 졌으면 작은 수가 앞. 승자 기록이 없거나 숫자 점수가 아니면(기권 등) 그대로
function orientScore(score: string | null, iWon: boolean | null): string {
  if (!score) return ''
  const mt = /^\s*(\d+)\s*:\s*(\d+)\s*$/.exec(score)
  if (!mt || iWon === null) return score
  const a = parseInt(mt[1]), b = parseInt(mt[2])
  const hi = Math.max(a, b), lo = Math.min(a, b)
  return iWon ? `${hi}:${lo}` : `${lo}:${hi}`
}
function scoreResult(myScoreText: string, iWon: boolean | null): '승' | '패' | '' {
  if (iWon === null || !/^\d+:\d+$/.test(myScoreText)) return ''
  return iWon ? '승' : '패'
}

// TBD 후보 계산 (본선 브래킷용)
function getTbdCandidates(finalsMatches: FinalsMatch[], matchId: string, abSlot: 'A' | 'B'): string[] {
  const PREV: Record<string, string> = {
    '결승': '4강', '4강': '8강', '8강': '16강', '16강': '32강', '32강': '64강', '64강': '128강',
    'F': 'SF', 'SF': 'QF', 'QF': 'R16', 'R16': 'R32', 'R32': 'R64', 'R64': 'R128',
  }
  const cur = finalsMatches.find(m => m.id === matchId)
  if (!cur) return []
  const prevRound = PREV[cur.round]
  if (!prevRound) return []
  const curList = finalsMatches
    .filter(m => m.division_id === cur.division_id && m.round === cur.round)
    .sort((a, b) => (a.slot ?? 0) - (b.slot ?? 0))
  const myLocalIdx = curList.findIndex(m => m.id === matchId)
  if (myLocalIdx < 0) return []
  const prevList = finalsMatches
    .filter(m => m.division_id === cur.division_id && m.round === prevRound)
    .sort((a, b) => (a.slot ?? 0) - (b.slot ?? 0))
  const pm = abSlot === 'A' ? prevList[myLocalIdx * 2] : prevList[myLocalIdx * 2 + 1]
  if (!pm) return []
  const strip = (raw: string) => raw.split('/').map(p => p.replace(/\(.*?\)/g, '').trim()).join('/')
  if (pm.status === 'FINISHED' && pm.winner_team_id) {
    const w = pm.winner_team_id === pm.team_a_id ? pm.team_a_name : pm.team_b_name
    return w && w !== 'TBD' ? [strip(w)] : []
  }
  const names: string[] = []
  if (pm.team_a_name && pm.team_a_name !== 'TBD') names.push(strip(pm.team_a_name))
  if (pm.team_b_name && pm.team_b_name !== 'TBD') names.push(strip(pm.team_b_name))
  return names
}

function PinTeamName({ name, isMy, finalsMatches, matchId, abSlot }: {
  name: string; isMy: boolean
  finalsMatches: FinalsMatch[]; matchId: string; abSlot: 'A' | 'B'
}) {
  const isTbd = !name || name === 'TBD'
  if (isTbd) {
    const candidates = getTbdCandidates(finalsMatches, matchId, abSlot)
    return (
      <div>
        {candidates.length > 0 ? (
          <div className="text-[13.5px] text-sub leading-snug">
            {candidates.map((c, i) => (
              <span key={i}>{i > 0 && <span className="text-faint"> / </span>}{c}</span>
            ))}
          </div>
        ) : (
          <div className="text-[15px] text-faint">미정</div>
        )}
      </div>
    )
  }
  return (
    <div>
      {isMy && <span className="inline-block mb-1 text-xs font-extrabold px-2 py-0.5 rounded-full bg-ball text-ink">내 팀</span>}
      <div className={`text-base leading-snug ${isMy ? 'font-extrabold text-accent' : 'font-bold'}`}>{name}</div>
    </div>
  )
}

function FinishedQueue({ items, row }: { items: CourtQueueMatch[]; row: (q: CourtQueueMatch) => string }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="border-t border-black/5">
      <button onClick={() => setOpen(!open)}
        className="min-h-[36px] w-full text-[13.5px] font-bold text-sub flex items-center gap-1">
        <Icon name={open ? 'chevronDown' : 'chevron'} size={14} />
        <span>완료 {items.length}경기</span>
      </button>
      {open && (
        <div className="pb-1">
          {items.map(q => (
            <div key={q.id} className="flex items-center gap-2 min-h-[32px] text-[13.5px] text-faint">
              <Icon name="check" size={14} className="shrink-0" />
              <span className="flex-1 truncate line-through">{row(q)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function CourtQueue({ queue, myMatchId, court, myTeamName }: {
  queue: CourtQueueMatch[]; myMatchId: string; court: string; myTeamName: string
}) {
  const [expanded, setExpanded] = useState(false)

  const liveIdx = queue.findIndex(m => m.status === 'IN_PROGRESS')
  const pendIdx = queue.findIndex(m => m.status === 'PENDING')
  const curIdx  = liveIdx >= 0 ? liveIdx : pendIdx
  const myIdx   = queue.findIndex(m => m.id === myMatchId)
  const remaining = curIdx >= 0 && myIdx >= 0 ? Math.max(0, myIdx - curIdx) : 0

  const iAmLive = liveIdx >= 0 && myIdx === liveIdx
  // 빨강 = 지금, 주황 = 다음, 녹색 = 아직 여유
  const GO = 'bg-liveSoft text-[#8f2419]', READY = 'bg-waitSoft text-[#7a4508]', FAR = 'bg-soft2 text-ink'
  const cfg =
    iAmLive         ? { tone: GO,    pulse: true,  label: '지금 경기 中!' } :
    remaining === 0 && liveIdx < 0
                    ? { tone: GO,    pulse: true,  label: '지금 바로 이동!' } :
    remaining <= 1  ? { tone: READY, pulse: false, label: '다음 경기 준비해주세요!' } :
                      { tone: FAR,   pulse: false, label: `앞에 ${remaining}경기 남음` }

  const currentMatch = curIdx >= 0 && !iAmLive ? queue[curIdx] : null
  // 내 팀이 들어 있는 줄은 내 팀을 앞에 (같은 코트의 내 다른 경기 포함)
  const row = (q: CourtQueueMatch) =>
    !!myTeamName && q.team_b_name === myTeamName ? `${q.team_b_name} vs ${q.team_a_name}` : `${q.team_a_name} vs ${q.team_b_name}`
  const finished = queue.filter(q => q.status === 'FINISHED')

  return (
    <div className={`${cfg.tone} pl-4 pr-3.5 pt-3 pb-[11px]`}>
      <div className="flex items-center gap-2">
        <span className={`w-2.5 h-2.5 rounded-full bg-current shrink-0 ${cfg.pulse ? 'animate-pulse' : ''}`} />
        <b className="flex-1 text-[17px] font-extrabold tracking-tight">{cfg.label}</b>
        <span className="shrink-0 inline-flex items-center gap-1 text-sm font-extrabold px-2.5 py-1 rounded-full bg-white/75">
          <Icon name="pin" size={14} />{court}
        </span>
      </div>
      {currentMatch && remaining > 0 && (
        <p className="mt-[5px] text-[13.5px] opacity-90">
          현재: {row(currentMatch)} ({currentMatch.division_name})
        </p>
      )}
      <button onClick={() => setExpanded(!expanded)} aria-expanded={expanded}
        className="mt-0.5 min-h-[34px] text-[13.5px] font-bold inline-flex items-center gap-[3px]">
        {expanded ? '순서 접기' : '순서 펼치기'}
        <Icon name="chevronDown" size={14} className={expanded ? 'rotate-180' : ''} />
      </button>

      {expanded && (
        <div className="mt-1 bg-white/70 rounded-xl px-3 py-1 text-[13.5px] text-body">
          {queue.filter(q => q.status !== 'FINISHED').map((q, i) => {
            const isLive = q.status === 'IN_PROGRESS'
            const isMe   = q.id === myMatchId
            return (
              <div key={q.id} className={`flex items-center gap-2 min-h-[36px] ${i > 0 ? 'border-t border-black/5' : ''}`}>
                <span className="tnum w-4 shrink-0 font-bold text-faint">{i + 1}</span>
                <span className={`flex-1 truncate ${isMe ? 'font-extrabold text-ink' : ''}`}>{row(q)}</span>
                {isLive && <span className="shrink-0 text-xs font-extrabold px-[7px] py-0.5 rounded-full bg-liveSoft text-live">진행 중</span>}
                {isMe && <span className="shrink-0 text-xs font-extrabold px-[7px] py-0.5 rounded-full bg-ball text-ink">내 경기</span>}
              </div>
            )
          })}
          {finished.length > 0 && <FinishedQueue items={finished} row={row} />}
        </div>
      )}
    </div>
  )
}
