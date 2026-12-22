'use client'
import { useState, useEffect, useRef } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import Icon from '@/components/Icon'
import { supabase } from '@/lib/supabase'
import { useEventSelect, EventChooser, EventBar } from '@/components/useEventSelect'
import { usePushSubscription } from '@/hooks/usePushSubscription'
import PushHelp, { usePushEnv } from '@/components/PushHelp'

type Mode = 'select' | 'individual' | 'team';

interface DivisionChoice {
  division_id: string | null
  division_name: string
  clubs: { id: string; name: string }[]
}

const NOTIF_DONE_KEY = 'pin_notif_done'

export default function PinPage() {
  const router = useRouter()
  // ✅ 대회 자동 선택 (같은 날 2개+면 선택 화면, ?event= 링크 지원) — 공용 훅
  const { selectedEvent, setSelectedEvent, needChoose, showChooser, chooserEvents, openChooser, cancelChooser, currentEvent, canChange } = useEventSelect()
  const [pin, setPin] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [mode, setMode] = useState<Mode>('select')
  const [teamTies, setTeamTies] = useState<any[]>([])
  const [divisionChoices, setDivisionChoices] = useState<DivisionChoice[]>([])
  const [selectedDivName, setSelectedDivName] = useState<string>('')
  const [viewDivId, setViewDivId] = useState<string | null>(null)   // '우리 부서 순위·대진 보기'용
  const [teamNotifPrompt, setTeamNotifPrompt] = useState(false)
  const [teamNextState, setTeamNextState] = useState<{ choices?: DivisionChoice[]; clubIds?: string[]; divId?: string | null } | null>(null)

  const { status: pushStatus, message: pushMessage, subscribeWithPin } = usePushSubscription()
  // 알림을 켤 수 없는 폰(카톡 브라우저·홈 화면 미추가 아이폰·차단)이면 켜기 버튼 대신 방법 안내
  const pushEnv = usePushEnv()
  const pushBlocked = !!pushEnv && pushEnv !== 'ok'
  const [loginSuccess, setLoginSuccess] = useState(false)
  const [loginPin, setLoginPin] = useState('')
  const [checkinLoading, setCheckinLoading] = useState(false)

  // ✅ 이미 로그인된 세션 있으면 바로 /pin/matches로 이동
  useEffect(() => {
    let raw = sessionStorage.getItem('pin_session')
    if (!raw) {
      const lsRaw = localStorage.getItem('pin_session')
      if (lsRaw) {
        try {
          const parsed = JSON.parse(lsRaw)
          if (parsed._savedAt && Date.now() - parsed._savedAt < 12 * 60 * 60 * 1000) {
            sessionStorage.setItem('pin_session', lsRaw)
            raw = lsRaw
          } else {
            localStorage.removeItem('pin_session')
          }
        } catch {
          localStorage.removeItem('pin_session')
        }
      }
    }
    // 대전 화면 '← 내 대전 목록'(?team=1)으로 온 주장은 개인전 화면으로 보내지 않음
    // 다른 대회 화면에서 '내 경기'(?event=)로 왔는데 기억된 PIN 이 다른 대회 것이면 → 그 대회 PIN 을 새로 넣게 둔다
    const sp = new URLSearchParams(window.location.search)
    const wantEvent = sp.get('event')
    let sessEvent: string | null = null
    try { sessEvent = raw ? JSON.parse(raw).event_id || null : null } catch {}
    const otherEvent = !!wantEvent && !!sessEvent && wantEvent !== sessEvent
    if (raw && sp.get('team') !== '1' && !otherEvent) router.replace('/pin/matches')
  }, [])

  // (대회 자동 선택·다른 탭 동기화는 useEventSelect 훅이 담당)

  useEffect(() => {
    if (pushStatus === 'success') {
      const t = setTimeout(() => router.push('/pin/matches'), 1500)
      return () => clearTimeout(t)
    }
  }, [pushStatus, router])

  async function handleIndividualSubmit() {
    if (!selectedEvent) { setError('대회 정보를 불러오는 중입니다. 잠시 후 다시 시도해주세요.'); return }
    if (pin.length !== 6) { setError('PIN 6자리를 입력해주세요.'); return }
    setError(''); setLoading(true)
    const { data, error: err } = await supabase.rpc('rpc_pin_login', {
      p_pin_code: pin, p_event_id: selectedEvent,
    })
    setLoading(false)
    if (err) { setError(err.message || 'PIN이 올바르지 않습니다.'); return }
    // 연속 실패 잠금 버전(025b)은 실패를 결과로 돌려준다
    if (!data?.success || !data?.token) { setError(data?.error || 'PIN이 올바르지 않습니다.'); return }

    const sessionData = { ...data, _savedAt: Date.now() }
    sessionStorage.setItem('pin_session', JSON.stringify(sessionData))
    sessionStorage.setItem('venue_pin', pin)
    sessionStorage.setItem('pin_event_id', selectedEvent)
    // ✅ localStorage에도 저장 → 다른 페이지 갔다 와도 튕기지 않음 (12시간 유효)
    localStorage.setItem('pin_session', JSON.stringify(sessionData))
    // ✅ DB 세션 만료 시 자동 재로그인용 — 탭을 닫았다 열어도 PIN 재입력 없이 복구
    localStorage.setItem('venue_pin', pin)
    localStorage.setItem('pin_event_id', selectedEvent)

    // ✅ PIN 로그인 성공 = 출전 신고 (즉시 check-in)
    //    알림 옵션(허용/건너뛰기/이미한 PIN)과 무관하게 운영자 대시보드에 즉시 반영
    //    fire-and-forget: UX 막지 않음. 단, 실패는 조용히 넘기지 말고 로그로 남긴다.
    //    (PIN 은 외부에서 조회 불가 — 서버가 세션 토큰으로 같은 PIN 팀 전체를 체크인)
    supabase.rpc('rpc_pin_check_in', { p_token: data.token }).then(({ error }) => {
      if (error) console.warn('[체크인] 실패:', error.message)
    })

    try {
      const donePins = JSON.parse(localStorage.getItem(NOTIF_DONE_KEY) || '[]') as string[]
      if (donePins.includes(pin)) {
        router.push('/pin/matches')
        return
      }
    } catch {}

    setLoginPin(pin)
    setLoginSuccess(true)
  }

  async function handleAllowNotification() {
    setCheckinLoading(true)
    let subscribeOk = false
    try {
      subscribeOk = await subscribeWithPin(loginPin, { mode: 'individual', eventId: selectedEvent })
      const pinTok = (() => { try { return JSON.parse(sessionStorage.getItem('pin_session') || '{}').token } catch { return null } })()
      const { error: checkinErr } = await supabase.rpc('rpc_pin_check_in', { p_token: pinTok })
      if (checkinErr) console.warn('[체크인] 실패:', checkinErr.message)
      // ✅ 구독이 실제로 성공했을 때만 '완료' 마킹
      //    (실패해도 마킹하면 다음 로그인부터 알림 프롬프트가 영영 안 떠서 재시도 기회가 사라짐)
      if (subscribeOk) markNotifDone(loginPin)
    } catch (e) {
      // 네트워크 오류 등으로 중간에 throw돼도 체크인 화면에 갇히지 않도록
      console.warn('[체크인] 예외:', e)
    } finally {
      setCheckinLoading(false)
    }
    if (!subscribeOk) {
      router.push('/pin/matches')
    }
  }

  function handleSkipNotification() {
    router.push('/pin/matches')
  }

  function markNotifDone(pinCode: string) {
    try {
      const donePins = JSON.parse(localStorage.getItem(NOTIF_DONE_KEY) || '[]') as string[]
      if (!donePins.includes(pinCode)) {
        donePins.push(pinCode)
        if (donePins.length > 20) donePins.shift()
        localStorage.setItem(NOTIF_DONE_KEY, JSON.stringify(donePins))
      }
    } catch {}
  }

  // 저장된 주장 PIN (대전 화면에서 넣은 것 포함, 12시간) — 목록으로 돌아올 때 PIN 다시 안 넣게
  function readCaptainPin(): string | null {
    const s = sessionStorage.getItem('captain_pin')
    if (s && s.length === 6) return s
    try {
      const parsed = JSON.parse(localStorage.getItem('captain_pin_session') || 'null')
      if (parsed?.pin && parsed._savedAt && Date.now() - parsed._savedAt < 12 * 60 * 60 * 1000) return parsed.pin
    } catch {}
    return null
  }

  function forgetCaptain() {
    sessionStorage.removeItem('captain_pin'); sessionStorage.removeItem('captain_div')
    try { localStorage.removeItem('captain_pin_session') } catch {}
    resetMode(); setMode('team')
  }

  // /pin?team=1 (대전 화면 '← 내 대전 목록') 또는 [단체전] 누름 → 저장된 PIN 있으면 바로 목록
  const autoTeamTried = useRef(false)
  useEffect(() => {
    const sp = new URLSearchParams(window.location.search)
    if (sp.get('team') === '1') setMode('team')
    else if (sp.get('ind') === '1') setMode('individual')   // 개인전 대회 화면의 '내 경기' 버튼
  }, [])
  useEffect(() => {
    if (mode !== 'team' || !selectedEvent || autoTeamTried.current) return
    autoTeamTried.current = true
    const saved = readCaptainPin()
    if (saved) { setPin(saved); handleTeamSubmit(saved, true) }
  }, [mode, selectedEvent])   // eslint-disable-line react-hooks/exhaustive-deps

  async function handleTeamSubmit(p: string = pin, auto = false) {
    if (p.length !== 6) { setError('팀 PIN 6자리를 입력해주세요.'); return }
    if (!selectedEvent) { setError('대회 정보를 불러오는 중입니다. 잠시 후 다시 시도해주세요.'); return }
    setError(''); setLoading(true)
    try {
      // 주장 PIN 확인은 서버에서 (PIN 은 외부에서 조회 불가, 연속 실패 시 잠금)
      // 같은 팀이 여러 부서로 신청한 경우 부서별 클럽이 모두 돌아온다
      const { data: res, error: rpcErr } = await supabase.rpc('rpc_captain_login', { p_event_id: selectedEvent, p_pin: p })
      if (rpcErr || !res?.success) {
        // 자동 복원 실패(다른 대회 PIN·만료 등)는 조용히 PIN 입력 화면으로
        if (auto) { setPin(''); setLoading(false); return }
        setError(res?.error || rpcErr?.message || '팀 PIN에 해당하는 클럽을 찾을 수 없습니다.'); setLoading(false); return
      }
      const clubs = (res.clubs || []) as { id: string; name: string; event_id: string; division_id: string | null; division_name: string | null }[]
      const divNameMap: Record<string, string> = {}
      for (const c of clubs) if (c.division_id && c.division_name) divNameMap[c.division_id] = c.division_name

      // 부서별 그룹핑
      const divMap = new Map<string, DivisionChoice>()
      for (const c of clubs) {
        const key = c.division_id || '_nodiv'
        const name = c.division_id ? (divNameMap[c.division_id] || '(부서 미지정)') : '단체전'
        if (!divMap.has(key)) divMap.set(key, { division_id: c.division_id, division_name: name, clubs: [] })
        divMap.get(key)!.clubs.push({ id: c.id, name: c.name })
      }

      sessionStorage.setItem('captain_pin', p)
      try { localStorage.setItem('captain_pin_session', JSON.stringify({ pin: p, _savedAt: Date.now() })) } catch {}
      setLoginPin(p)

      const allChoices = [...divMap.values()]
      const allClubIds = clubs.map(c => c.id)

      // 이미 알림 등록한 PIN이면 바로 다음 단계로 (저장된 PIN 으로 돌아온 경우도 — 알림 안내는 처음 한 번만)
      let alreadyDone = auto
      try {
        const donePins = JSON.parse(localStorage.getItem(NOTIF_DONE_KEY) || '[]') as string[]
        alreadyDone = alreadyDone || donePins.includes(p)
      } catch {}

      if (alreadyDone) {
        if (divMap.size > 1) {
          // 돌아온 경우 마지막에 고른 부서 목록으로 바로
          const last = auto ? allChoices.find(c => (c.division_id || '_nodiv') === sessionStorage.getItem('captain_div')) : undefined
          if (last) { await loadTiesForClubs(last.clubs.map(c => c.id), last.division_name, last.division_id); return }
          setDivisionChoices(allChoices); setLoading(false); return
        }
        await loadTiesForClubs(allClubIds, undefined, allChoices[0]?.division_id)
        return
      }

      // 알림 등록 안 한 PIN → 알림 켜기 화면 표시 후 계속
      setTeamNextState(divMap.size > 1 ? { choices: allChoices } : { clubIds: allClubIds, divId: allChoices[0]?.division_id })
      setTeamNotifPrompt(true)
    } catch { setError('서버 오류가 발생했습니다.') }
    finally { setLoading(false) }
  }

  async function handleTeamAllowNotification() {
    setCheckinLoading(true)
    try {
      const ok = await subscribeWithPin(loginPin, { mode: 'team', eventId: selectedEvent })
      // ✅ 구독 성공 시에만 마킹 — 실패 시 다음 로그인에서 다시 프롬프트
      if (ok) markNotifDone(loginPin)
    } finally {
      setCheckinLoading(false)
    }
    proceedTeamAfterNotif()
  }

  function handleTeamSkipNotification() {
    proceedTeamAfterNotif()
  }

  function proceedTeamAfterNotif() {
    setTeamNotifPrompt(false)
    if (teamNextState?.choices) {
      setDivisionChoices(teamNextState.choices)
    } else if (teamNextState?.clubIds) {
      loadTiesForClubs(teamNextState.clubIds, undefined, teamNextState.divId)
    }
    setTeamNextState(null)
  }

  async function loadTiesForClubs(clubIds: string[], divName?: string, divId?: string | null) {
    setViewDivId(divId || null)
    setError(''); setLoading(true)
    try {
      const orFilter = clubIds
        .flatMap(id => [`club_a_id.eq.${id}`, `club_b_id.eq.${id}`])
        .join(',')

      const { data: ties } = await supabase
        .from('ties')
        .select('id, tie_order, status, round, club_a:clubs!ties_club_a_id_fkey(id, name), club_b:clubs!ties_club_b_id_fkey(id, name)')
        .or(orFilter)
        .eq('event_id', selectedEvent)   // ✅ 과거 대회 ties 차단 (defense in depth)
        // 끝난 대전(completed/bye)은 status 로 빠짐. 예선·풀리그는 2승 뒤에도 남은 복식 입력이 필요하므로
        // winning_club_id 로 숨기지 않음 (본선은 2승 = completed)
        .in('status', ['pending', 'lineup_phase', 'lineup_ready', 'in_progress'])
        .order('tie_order')

      if (!ties || ties.length === 0) { setError(`${divName ? divName + ' · ' : ''}진행중인 타이가 없습니다.`); return }

      if (divName) setSelectedDivName(divName)

      // ✅ 같은 팀이 여러 라운드(예선+본선)에 있을 수 있어, tie 1개만 있어도
      //    라운드 보고 선택할 수 있도록 항상 리스트로 표시 (자동 push 제거)
      setTeamTies(ties)
    } finally { setLoading(false) }
  }

  // round 한글 라벨
  function roundKR(round: string | null): string {
    if (!round) return ''
    const m: Record<string, string> = {
      group: '예선', full_league: '풀리그',
      round_of_32: '32강', round_of_16: '16강',
      quarter: '8강', semi: '4강', final: '결승',
    }
    return m[round] || round
  }
  function roundColor(round: string | null): string {
    if (!round) return 'bg-page text-sub'
    const tournament = ['round_of_32','round_of_16','quarter','semi','final']
    return tournament.includes(round) ? 'bg-ink text-white' : 'bg-soft2 text-ink'
  }

  async function pickDivision(choice: DivisionChoice) {
    sessionStorage.setItem('captain_div', choice.division_id || '_nodiv')
    setDivisionChoices([])
    await loadTiesForClubs(choice.clubs.map(c => c.id), choice.division_name, choice.division_id)
  }

  function goToTie(tieId: string) {
    // ✅ tie별 키 + 일반 키 + localStorage(12시간) 모두 저장
    //    /lineup 페이지가 tie별 키를 먼저 보므로 반드시 같이 저장해야 PIN 재입력 방지
    sessionStorage.setItem('captain_pin', pin)
    sessionStorage.setItem(`captain_pin_${tieId}`, pin)
    try {
      localStorage.setItem('captain_pin_session', JSON.stringify({ pin, _savedAt: Date.now() }))
    } catch {}
    router.push(`/lineup/${tieId}`)
  }

  function resetMode() {
    autoTeamTried.current = false
    setMode('select'); setPin(''); setError('')
    setTeamTies([]); setDivisionChoices([]); setSelectedDivName('')
    setTeamNotifPrompt(false); setTeamNextState(null)
  }

  if (loginSuccess) {
    return (
      <div className="min-h-screen bg-page text-body flex flex-col items-center justify-center px-[22px] py-8">
        <span className="w-[84px] h-[84px] rounded-full bg-ball text-ink flex items-center justify-center">
          <Icon name="bell" size={40} />
        </span>
        <h1 className="mt-[18px] text-[23px] font-extrabold tracking-tight text-center">참석 확인 &amp; 알림 받기</h1>
        <p className="mt-2 text-[15.5px] text-sub text-center">
          알림을 허용하면 <strong className="text-body">참석 확인</strong>이 자동으로 완료됩니다.
        </p>
        <div className="w-full max-w-sm mt-[18px] space-y-3">
          {pushStatus === 'success' ? (
            <div className="bg-white rounded-[20px] text-center px-4 py-6">
              <span className="mx-auto w-12 h-12 rounded-full bg-soft2 text-accent flex items-center justify-center"><Icon name="check" size={26} /></span>
              <p className="mt-3 text-accent font-extrabold text-lg">참석 확인 완료!</p>
              <p className="text-sub text-sm mt-1">{pushMessage}</p>
              <p className="text-faint text-sm mt-2">경기 목록으로 이동 중...</p>
            </div>
          ) : (
            <>
              <ul className="bg-white rounded-[20px] px-4 py-1.5">
                {NOTIF_POINTS.map((t, i) => (
                  <li key={t} className={`flex items-center gap-[11px] min-h-[52px] text-[15.5px] font-semibold ${i > 0 ? 'border-t border-line' : ''}`}>
                    <Icon name="check" size={20} className="text-accent" />{t}
                  </li>
                ))}
              </ul>
              <PushHelp env={pushEnv} />
              {!pushBlocked && <button
                onClick={handleAllowNotification}
                disabled={pushStatus === 'loading' || checkinLoading}
                className={`${BTN} bg-ball text-ink disabled:opacity-50`}
              >
                {(pushStatus === 'loading' || checkinLoading) ? '처리 중...' : <>참석 확인 &amp; 알림 켜기</>}
              </button>}
              {pushStatus === 'error' && (
                <p className="text-[13.5px] text-live text-center">{pushMessage}</p>
              )}
              {/* '알림 없이 계속하기'는 알림을 켤 수 없는 폰(차단·미지원)이나 켜기에 실패했을 때만 — 늘 보이면 대부분 이걸 누름 */}
              {(pushBlocked || pushStatus === 'error') ? (
                <button onClick={handleSkipNotification} className={BTN_TEXT}>
                  알림 없이 계속하기
                </button>
              ) : (
                <p className="text-[13px] text-faint text-center">버튼을 누르면 폰이 알림을 허용할지 묻습니다. &quot;허용&quot;을 눌러 주세요.</p>
              )}
            </>
          )}
        </div>
      </div>
    )
  }

  // ✅ 같은 날 대회가 2개 이상이면 먼저 고르게 함 · [대회 변경] 누르면 직접 고름
  if (showChooser) return <EventChooser events={chooserEvents} onPick={id => { setSelectedEvent(id); setError('') }} onCancel={cancelChooser} currentId={selectedEvent}
    {...(needChoose ? {} : { title: '대회를 선택하세요', subtitle: '참가하는 대회를 눌러주세요.' })} />

  return (
    <div className="min-h-screen bg-page text-body flex flex-col items-center px-5 pt-2 pb-8">
      <Link href="/" className="self-start inline-flex items-center gap-1 min-h-[44px] text-[15px] font-bold text-sub">
        <Icon name="chevronLeft" size={16} />홈으로
      </Link>
      <span className="mt-[18px] w-[72px] h-[72px] rounded-full bg-ink text-ball flex items-center justify-center">
        <Icon name="ball" size={34} />
      </span>
      <h1 className="mt-3.5 text-[25px] font-extrabold tracking-tight">내 경기</h1>
      <p className="mt-[3px] mb-4 text-[15px] text-sub text-center">내 팀 전용 PIN으로 들어갑니다</p>

      <EventBar event={currentEvent} onChange={openChooser} canChange={canChange} />
      <div className="w-full max-w-sm space-y-3">
        {/* 알림이 안 되는 폰이면 PIN 넣기 전에 먼저 안내 — 다른 브라우저/홈 화면 아이콘으로 옮기면 PIN 을 다시 넣어야 하므로
            (단체전 알림 켜기 화면은 자체 안내가 있어 중복 표시 안 함) */}
        {!teamNotifPrompt && <PushHelp env={pushEnv} compact />}
        {mode === 'select' && (
          <div className="space-y-2">
            <button onClick={() => setMode('individual')} className={MODE_CARD}>
              <span className={MODE_ICON}><Icon name="user" size={24} /></span>
              <span className="flex-1 min-w-0">
                <b className="block text-[19px] font-extrabold tracking-tight">개인전</b>
                <span className="block text-sm text-sub">선수 PIN으로 점수 입력</span>
              </span>
              <Icon name="chevron" size={18} className="text-faint" />
            </button>
            <button onClick={() => setMode('team')} className={MODE_CARD}>
              <span className={MODE_ICON}><Icon name="users" size={24} /></span>
              <span className="flex-1 min-w-0">
                <b className="block text-[19px] font-extrabold tracking-tight">단체전</b>
                <span className="block text-sm text-sub">팀장 PIN으로 오더 제출 · 점수 입력</span>
              </span>
              <Icon name="chevron" size={18} className="text-faint" />
            </button>
          </div>
        )}

        {mode === 'individual' && (
          <>
            <p className="text-center text-[15px] text-sub font-bold">개인전 · PIN 6자리를 입력하세요</p>
            <input type="tel" maxLength={6} value={pin}
              onChange={e => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
              onKeyDown={e => e.key === 'Enter' && handleIndividualSubmit()}
              placeholder="000000" aria-label="PIN 6자리"
              className={PIN_INPUT} autoFocus />
            {error && <p className="text-live text-sm font-semibold text-center">{error}</p>}
            <button onClick={handleIndividualSubmit} disabled={loading || pin.length !== 6}
              className={`${BTN} bg-ink text-white disabled:opacity-40`}>
              {loading ? '확인 중...' : '로그인'}
            </button>
            <button onClick={resetMode} className={BTN_TEXT}>뒤로가기</button>
          </>
        )}

        {mode === 'team' && teamNotifPrompt && (
          <div className="space-y-3 text-center">
            <span className="mx-auto w-[72px] h-[72px] rounded-full bg-ball text-ink flex items-center justify-center">
              <Icon name="bell" size={34} />
            </span>
            <h2 className="font-extrabold text-xl tracking-tight">알림 받기 (휴대폰 꺼져 있어도 OK)</h2>
            <p className="text-[14.5px] text-sub">
              내 팀 코트 차례가 오면 앱이 꺼져 있어도 알림이 와요.<br />
              <span className="text-faint">여러 부서 등록시 모든 부서 알림 한 번에 등록됩니다.</span>
            </p>
            {pushStatus === 'success' ? (
              <div className="py-2">
                <span className="mx-auto w-12 h-12 rounded-full bg-soft2 text-accent flex items-center justify-center"><Icon name="check" size={26} /></span>
                <p className="mt-2 text-accent font-extrabold">알림 설정 완료!</p>
                <button onClick={proceedTeamAfterNotif}
                  className={`${BTN} mt-3 bg-ink text-white`}>다음</button>
              </div>
            ) : (
              <>
                <PushHelp env={pushEnv} />
                {!pushBlocked && <button onClick={handleTeamAllowNotification}
                  disabled={pushStatus === 'loading' || checkinLoading}
                  className={`${BTN} bg-ball text-ink disabled:opacity-50`}>
                  {(pushStatus === 'loading' || checkinLoading) ? '처리 중...' : '알림 켜기'}
                </button>}
                {pushStatus === 'error' && <p className="text-[13.5px] text-live">{pushMessage}</p>}
                {/* 건너뛰기는 알림을 켤 수 없는 폰이나 켜기에 실패했을 때만 */}
                {(pushBlocked || pushStatus === 'error') && (
                  <button onClick={handleTeamSkipNotification} className={BTN_TEXT}>
                    알림 없이 계속하기
                  </button>
                )}
              </>
            )}
          </div>
        )}

        {mode === 'team' && !teamNotifPrompt && teamTies.length === 0 && divisionChoices.length === 0 && (
          <>
            <p className="text-center text-[15px] text-sub font-bold">단체전 · 팀장 PIN 6자리를 입력하세요</p>
            <input type="tel" maxLength={6} value={pin}
              onChange={e => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
              onKeyDown={e => e.key === 'Enter' && handleTeamSubmit()}
              placeholder="000000" aria-label="팀장 PIN 6자리"
              className={PIN_INPUT} autoFocus />
            {error && <p className="text-live text-sm font-semibold text-center">{error}</p>}
            <button onClick={() => handleTeamSubmit()} disabled={loading || pin.length !== 6}
              className={`${BTN} bg-ink text-white disabled:opacity-40`}>
              {loading ? '확인 중...' : '확인'}
            </button>
            <button onClick={resetMode} className={BTN_TEXT}>뒤로가기</button>
          </>
        )}

        {mode === 'team' && divisionChoices.length > 0 && (
          <>
            <p className="text-center text-[17px] font-extrabold tracking-tight">부서를 선택하세요</p>
            <p className="text-[13.5px] text-sub text-center">동일 팀장 PIN으로 여러 부서에 신청되어 있습니다</p>
            <div className="space-y-2">
              {divisionChoices.map(c => (
                <button key={c.division_id || '_nodiv'} onClick={() => pickDivision(c)}
                  disabled={loading}
                  className="press w-full bg-white rounded-[18px] px-4 py-3.5 text-left disabled:opacity-50">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-[17px] font-extrabold tracking-tight text-ink">{c.division_name}</div>
                      <div className="text-[13.5px] text-sub mt-0.5">
                        {c.clubs.map(cl => cl.name).join(', ')}
                      </div>
                    </div>
                    <Icon name="chevron" size={18} className="text-faint" />
                  </div>
                </button>
              ))}
            </div>
            {error && <p className="text-live text-sm font-semibold text-center">{error}</p>}
            <button onClick={resetMode} className={BTN_TEXT}>뒤로가기</button>
          </>
        )}

        {mode === 'team' && teamTies.length > 0 && (
          <>
            <p className="text-center text-[17px] font-extrabold tracking-tight">
              {selectedDivName ? `${selectedDivName} · 대전 선택` : '타이를 선택하세요'}
            </p>
            <div className="space-y-2">
              {(() => {
                // 같은 두 팀 조합이 여러 번 나타나면 표시 강조 (예선+본선 케이스)
                const pairCount = new Map<string, number>()
                for (const t of teamTies) {
                  const key = [t.club_a?.id, t.club_b?.id].sort().join('|')
                  pairCount.set(key, (pairCount.get(key) || 0) + 1)
                }
                return teamTies.map((tie: any) => {
                  const key = [tie.club_a?.id, tie.club_b?.id].sort().join('|')
                  const isDup = (pairCount.get(key) || 0) > 1
                  return (
                    <button key={tie.id} onClick={() => goToTie(tie.id)}
                      className={`press w-full bg-white rounded-[18px] px-4 py-3.5 text-left ${isDup ? 'ring-2 ring-wait' : ''}`}>
                      <div className="flex items-center justify-between gap-2 mb-1.5">
                        <span className={`text-[12.5px] px-[9px] py-[3px] rounded-full font-extrabold ${roundColor(tie.round)}`}>
                          {roundKR(tie.round)}
                        </span>
                        <span className="tnum text-[13px] text-faint">#{tie.tie_order || '-'}</span>
                      </div>
                      <div className="flex items-center text-[16.5px]">
                        <span className="font-bold">{tie.club_a?.name}</span>
                        <span className="text-faint text-sm mx-2">vs</span>
                        <span className="font-bold">{tie.club_b?.name}</span>
                      </div>
                      {isDup && (
                        <p className="text-[13px] font-semibold text-wait mt-1.5">같은 팀이 여러 라운드에 있어요. 라운드를 잘 확인하세요.</p>
                      )}
                    </button>
                  )
                })
              })()}
            </div>
            <Link href={`/events/${selectedEvent}?from=team${viewDivId ? `&div=${viewDivId}` : ''}`}
              className="press w-full min-h-[50px] px-4 rounded-[18px] bg-soft2 text-ink text-[15.5px] font-extrabold flex items-center gap-2">
              <Icon name="bracket" size={19} />
              <span className="flex-1">우리 부서 순위 · 대진 보기</span>
              <Icon name="chevron" size={17} />
            </Link>
            <div className="flex justify-center gap-5 text-[14px] font-bold">
              {selectedDivName && <button onClick={() => { sessionStorage.removeItem('captain_div'); setTeamTies([]); handleTeamSubmit(pin, true) }}
                className="text-ink min-h-[40px]">부서 바꾸기</button>}
              <button onClick={forgetCaptain} className="text-sub min-h-[40px]">다른 PIN으로 로그인</button>
            </div>
            <button onClick={resetMode} className={BTN_TEXT}>뒤로가기</button>
          </>
        )}
      </div>
    </div>
  )
}

// ── 화면 공통 모양 ──
const BTN = 'press w-full min-h-[54px] rounded-2xl text-[17px] font-extrabold tracking-tight flex items-center justify-center gap-2'
const BTN_TEXT = 'w-full min-h-[44px] text-[15px] font-bold text-sub'
const PIN_INPUT = 'tnum w-full h-[68px] text-center text-[30px] font-extrabold tracking-[0.45em] pl-[0.45em] bg-white border-2 border-line rounded-[18px] outline-none focus:border-ink2 placeholder:text-[#c3ccc6]'
const MODE_CARD = 'press w-full flex items-center gap-[13px] min-h-[84px] px-3.5 py-[13px] bg-white rounded-[20px] text-left'
const MODE_ICON = 'shrink-0 w-[50px] h-[50px] rounded-full bg-soft2 text-ink flex items-center justify-center'
const NOTIF_POINTS = ['내 코트 차례가 되면 알림', '코트가 바뀌어도 알림', '앱이 꺼져 있어도 옵니다']
