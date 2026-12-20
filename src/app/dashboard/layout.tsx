// ============================================================
// src/app/dashboard/layout.tsx
// ✅ 대회 선택 드롭다운 복구
// ✅ 페이지 이동 시 대회 고정 (router.refresh 제거)
// ✅ AggregateError 방지 (async/await + try/finally)
// ✅ 대회 자동 선택: 오늘 기준 가장 가까운 미래 대회 우선
// ✅ localStorage 사용 → 다른 탭/창과 대회 선택 동기화
// ✅ 푸시 알림 로그 메뉴 추가 (/dashboard/push-logs)
// ============================================================
'use client'
import { useEffect, useRef, useState } from 'react'
import { useRouter, usePathname } from 'next/navigation'
import Link from 'next/link'
import { supabase } from '@/lib/supabase'
import { EventChooser, kstToday, type EventLite } from '@/components/useEventSelect'
import { isAdminOnlyPath } from '@/lib/admin-only-paths'

// ✅ 운영자는 배정된 대회만 보이게 (allowed=null → 메인 관리자, 전체)
function scopeEvents(list: EventLite[], allowed: string[] | null): EventLite[] {
  return allowed ? list.filter(e => allowed.includes(e.id)) : list
}

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  const router   = useRouter()
  const pathname = usePathname()
  const [user, setUser]           = useState<any>(null)
  const [checking, setChecking]   = useState(true)
  const [menuOpen, setMenuOpen]   = useState(false)
  const [eventId, setEventId]     = useState('')
  const [events, setEvents]       = useState<EventLite[]>([])
  const [todayEvents, setTodayEvents] = useState<EventLite[]>([])   // 오늘 날짜 대회들
  const [needChoose, setNeedChoose]   = useState(false)             // 같은 날 2개+ → 선택 화면
  const [viewer, setViewer]           = useState(false)             // 보기 전용 계정 (저장 안 됨)
  const [role, setRole]               = useState('')                // 'admin' | 'operator'
  const [allowedIds, setAllowedIds]   = useState<string[] | null>(null)  // null = 전체(관리자)
  const allowedRef = useRef<string[] | null>(null)                  // 목록 갱신 리스너용
  const [openIndiv, setOpenIndiv] = useState(false)
  const [openTeam, setOpenTeam]   = useState(false)

  const isLoginPage = pathname === '/dashboard/login'

  // 개인전/단체전 하위 경로 (단체전 경로가 /dashboard/teams/… 라 단체전 먼저 판단)
  const teamPaths  = ['/dashboard/teams/clubs', '/dashboard/teams/groups', '/dashboard/teams/ties', '/dashboard/teams/standings', '/dashboard/teams/bracket']
  const indivPaths = ['/dashboard/teams', '/dashboard/groups', '/dashboard/tournament']
  const onTeamPath  = teamPaths.some(p => pathname.startsWith(p))
  const onIndivPath = !onTeamPath && indivPaths.some(p => pathname === p || pathname.startsWith(p + '/'))

  // ✅ 선택한 대회의 종류에 맞는 메뉴만 보여 줌 (개인전 대회 → 개인전 메뉴, 단체전 대회 → 단체전 메뉴)
  //    종류를 모르면(옛 대회 등) 둘 다
  const eventType = events.find(e => e.id === eventId)?.event_type || null
  const showIndiv = eventType !== 'team'
  const showTeam  = eventType !== 'individual'

  // 하위 경로면 자동 펼침, 메뉴가 하나만 보이면 그 메뉴를 펼쳐 둠
  useEffect(() => {
    if (onTeamPath)        { setOpenTeam(true);  setOpenIndiv(false) }
    else if (onIndivPath)  { setOpenIndiv(true); setOpenTeam(false)  }
    else if (eventType === 'team')       setOpenTeam(true)
    else if (eventType === 'individual') setOpenIndiv(true)
  }, [pathname, eventType])  // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (isLoginPage) { setChecking(false); return }

    let unsubFn = () => {}

    async function init() {
      try {
        // 1. 세션 확인
        const { data: authData } = await supabase.auth.getSession()
        const session = authData?.session ?? null
        if (!session) { router.push('/dashboard/login'); return }
        setUser(session.user)

        // 1-1. 내 권한 (역할 + 접근 가능 대회). 운영자는 배정된 대회만, 메인 관리자는 전체
        //      ⚠️ rpc_my_access가 아직 없거나(마이그레이션 015 미적용) 오류면 기존처럼
        //      전체 접근으로 동작(fail-open) — 유일한 계정인 메인 관리자가 잠기는 것 방지
        const { data: access, error: accessErr } = await supabase.rpc('rpc_my_access')
        let myRole: string = (access as any)?.role || ''
        let myIds: string[] | null
        // 점검용 보기 전용 계정 (DB 역할 viewer_ro, 050): 모든 화면을 보여 주되 DB 가 쓰기를 전부 거절한다
        const isViewer = (session.user as any)?.role === 'viewer_ro'
        setViewer(isViewer)
        if (isViewer) { myRole = 'admin'; myIds = null }
        else if (accessErr) {
          console.warn('[Dashboard] rpc_my_access 없음/오류 → 전체 접근(레거시):', accessErr.message)
          myRole = 'admin'; myIds = null
        } else {
          myIds = myRole === 'admin'
            ? null
            : (Array.isArray((access as any)?.event_ids) ? (access as any).event_ids : [])
        }
        setRole(myRole); setAllowedIds(myIds); allowedRef.current = myIds

        // 2. 대회 목록 로드 (날짜 오름차순) → 권한 범위로 제한
        const { data: evList } = await supabase
          .from('events').select('id, name, date, event_type')
          .order('date', { ascending: true })
        const list = scopeEvents(evList ?? [], myIds)
        setEvents(list)

        // 3. 대회 ID 결정 (localStorage 사용 → 다른 창과 공유)
        //    ✅ 같은 날 대회가 2개 이상이면 몰래 자동 선택하지 않고 고르게 한다
        //       (주최가 다른 대회를 실수로 만지는 것 방지)
        const today = kstToday()
        const todays = list.filter(e => e.date === today)
        setTodayEvents(todays)

        const stored = localStorage.getItem('dashboard_event_id')
        const storedValid = stored && list.some(e => e.id === stored)
        const storedIsToday = todays.some(e => e.id === stored)

        if (storedValid && (todays.length < 2 || storedIsToday)) {
          // 이 기기에서 이미 고른 대회 (오늘 2개+면 그 중 하나일 때만 인정)
          setEventId(stored!)
        } else if (todays.length >= 2) {
          // 오늘 대회 여러 개 → 선택 화면
          setNeedChoose(true)
        } else {
          const upcoming = list.filter(e => e.date >= today)
          const fallback = [...list].reverse()
          const best = upcoming[0] ?? fallback[0]
          const id = best?.id ?? ''
          if (id) {
            setEventId(id)
            localStorage.setItem('dashboard_event_id', id)
            window.dispatchEvent(new Event('dashboard_event_changed'))
          }
        }

      } catch (e) {
        console.error('[Dashboard] init error:', e)
        router.push('/dashboard/login')
      } finally {
        setChecking(false)
      }
    }

    init()

    // 4. 인증 상태 변화 감지
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_ev, session) => {
      if (!session && !isLoginPage) router.push('/dashboard/login')
      else if (session) setUser(session.user)
    })
    unsubFn = () => subscription.unsubscribe()
    return () => unsubFn()
  }, [router, isLoginPage])

  // ✅ 동기화 등으로 대회 목록이 바뀌면 드롭다운 자동 갱신
  //    (기존엔 마운트 시 1회만 로드 → 새 대회 연동 후 새로고침해야 보였음)
  useEffect(() => {
    if (isLoginPage) return
    async function refreshEvents() {
      const { data } = await supabase
        .from('events').select('id, name, date, event_type')
        .order('date', { ascending: true })
      if (data) setEvents(scopeEvents(data, allowedRef.current))
    }
    window.addEventListener('dashboard_events_changed', refreshEvents)
    window.addEventListener('focus', refreshEvents)
    return () => {
      window.removeEventListener('dashboard_events_changed', refreshEvents)
      window.removeEventListener('focus', refreshEvents)
    }
  }, [isLoginPage])

  async function handleLogout() { await supabase.auth.signOut(); router.push('/') }

  function handleEventChange(id: string) {
    setEventId(id)
    localStorage.setItem('dashboard_event_id', id)
    window.dispatchEvent(new Event('dashboard_event_changed'))
  }

  if (isLoginPage) return <>{children}</>
  if (checking) return <div className="min-h-screen flex items-center justify-center text-faint">인증 확인 중...</div>
  // ✅ 운영자인데 배정된 대회가 없으면 안내 (관리자에게 배정 요청)
  if (role !== 'admin' && allowedIds && allowedIds.length === 0) return (
    <div className="min-h-screen flex items-center justify-center bg-soft p-4">
      <div className="bg-white rounded-2xl border border-line p-6 w-full max-w-md text-center">
        <div className="text-3xl mb-2">📭</div>
        <p className="font-bold">배정된 대회가 없습니다</p>
        <p className="text-xs text-faint mt-1">
          {role ? '메인 관리자에게 담당 대회 배정을 요청하세요.' : '이 계정은 운영자로 등록되어 있지 않습니다. 메인 관리자에게 문의하세요.'}
        </p>
        <button onClick={handleLogout} className="mt-4 text-xs text-faint hover:text-live">🚪 로그아웃</button>
      </div>
    </div>
  )
  // ✅ 같은 날 대회가 2개 이상이면 먼저 고르게 함
  if (needChoose) return (
    <EventChooser events={todayEvents} title="오늘 운영할 대회를 선택하세요"
      subtitle={`오늘 대회가 ${todayEvents.length}개 있습니다. 담당 대회를 눌러주세요.`}
      onPick={id => { handleEventChange(id); setNeedChoose(false) }} />
  )

  const isOperator = role !== 'admin'

  function navLink(href: string, label: string, emoji: string, indent = false) {
    if (isOperator && isAdminOnlyPath(href)) return null
    const fullHref = href.includes('event_id') ? href
      : (href.startsWith('/dashboard/teams/') && href !== '/dashboard/teams'
          ? `${href}?event_id=${eventId}` : href)
    const isActive = pathname === href || pathname.startsWith(href + '/') || pathname.startsWith(href + '?')
    return (
      <Link key={href} href={fullHref} onClick={() => setMenuOpen(false)}
        className={`flex items-center gap-2 ${indent ? 'pl-8' : 'px-3'} pr-3 py-2 rounded-lg text-sm transition-all ${
          isActive ? 'bg-soft2 text-accent font-bold' : 'text-sub hover:bg-soft'
        }`}>
        <span className="text-sm">{emoji}</span> {label}
      </Link>
    )
  }

  const currentEventName = events.find(e => e.id === eventId)?.name || ''

  return (
    <div className="min-h-screen flex flex-col md:flex-row bg-page text-body">
      {/* Mobile Header */}
      <div className="md:hidden bg-white border-b px-4 py-3 flex items-center justify-between sticky top-0 z-20">
        <button onClick={() => setMenuOpen(!menuOpen)} className="text-xl">☰</button>
        <div className="min-w-0 text-center">
          <div className="font-bold text-sm">⚙️ 운영 대시보드</div>
          {currentEventName && (
            <div className="text-[11px] text-accent font-semibold truncate max-w-[60vw]">📌 {currentEventName}</div>
          )}
        </div>
        <button onClick={handleLogout} className="text-xs text-faint">로그아웃</button>
      </div>

      {/* Sidebar */}
      <aside className={`${menuOpen ? 'block' : 'hidden'} md:block w-full md:w-56 bg-white border-r border-line md:min-h-screen flex-shrink-0 print:!hidden`}>
        <div className="hidden md:block p-4 border-b">
          <Link href="/" className="text-xs text-faint hover:text-sub">← 홈으로</Link>
          <h2 className="font-bold mt-1">⚙️ 운영 대시보드</h2>
          <p className="text-xs text-faint mt-0.5 truncate">{user?.email}</p>
          {currentEventName && (
            <div className="mt-2 rounded-lg bg-soft2 border border-accent/30 px-2.5 py-1.5">
              <div className="text-[10px] text-accent">현재 운영 중</div>
              <div className="text-xs font-bold text-accent truncate">📌 {currentEventName}</div>
            </div>
          )}
        </div>

        {/* 대회 선택 드롭다운 */}
        <div className="p-3 border-b bg-soft">
          <label className="text-xs text-faint block mb-1">📅 대회 선택</label>
          <select
            value={eventId}
            onChange={e => handleEventChange(e.target.value)}
            className="w-full text-xs border border-line rounded-lg px-2 py-1.5 bg-white text-body focus:outline-none focus:border-accent"
          >
            {events.length === 0 && <option value="">대회 없음</option>}
            {events.map(ev => (
              <option key={ev.id} value={ev.id}>{ev.name}</option>
            ))}
          </select>
        </div>

        <nav className="p-2 space-y-0.5">
          {navLink('/dashboard', '홈', '🏠')}

          {/* 개인전 */}
          {showIndiv && !isOperator && <>
          <button onClick={() => setOpenIndiv(!openIndiv)}
            className={`w-full flex items-center justify-between px-3 py-2.5 rounded-lg text-sm transition-all ${
              openIndiv ? 'bg-soft2 text-body font-bold' : 'text-sub hover:bg-soft'
            }`}>
            <span>🎾 개인전</span>
            <span className="text-xs text-faint">{openIndiv ? '▲' : '▼'}</span>
          </button>
          {openIndiv && (
            <div className="space-y-0.5">
              {navLink('/dashboard/teams',      '팀 관리',      '👥', true)}
              {navLink('/dashboard/groups',     '조편성',       '🔢', true)}
              {navLink('/dashboard/tournament', '본선 토너먼트', '🏆', true)}
            </div>
          )}
          </>}

          {/* 단체전 */}
          {showTeam && <>
          <button onClick={() => setOpenTeam(!openTeam)}
            className={`w-full flex items-center justify-between px-3 py-2.5 rounded-lg text-sm transition-all ${
              openTeam ? 'bg-soft2 text-body font-bold' : 'text-sub hover:bg-soft'
            }`}>
            <span>📋 단체전</span>
            <span className="text-xs text-faint">{openTeam ? '▲' : '▼'}</span>
          </button>
          {openTeam && (
            <div className="space-y-0.5">
              {navLink('/dashboard/teams/clubs',     '클럽·시드 관리', '🏟️', true)}
              {navLink('/dashboard/teams/groups',    '조편성·순위',   '⚔️', true)}
              {navLink('/dashboard/teams/ties',      '대전 관리',     '🎾', true)}
              {navLink('/dashboard/teams/bracket',   '토너먼트',      '🏆', true)}
            </div>
          )}
          </>}

          <hr className="my-2" />
          {/* 보조운영자: 대진표는 보기 전용 화면으로 (토너먼트 화면은 생성·삭제 버튼이 있어 메인 관리자만) */}
          {isOperator && navLink('/dashboard/bracket-view', '대진표 보기', '🏆')}
          {navLink('/dashboard/courts',    '코트 배정',  '🏟')}
          {navLink('/dashboard/sheet',     '순서표·공지', '📋')}
          {navLink('/dashboard/precheck',  '대회 전 점검', '🩺')}
          {navLink('/dashboard/sync',      '앱A 연동',   '🔄')}
          {/* ✅ [FIX] label에서 이모지 제거 → emoji 파라미터와 중복 방지 */}
          {navLink('/dashboard/push-logs', '알림 로그',  '📡')}
          {navLink('/dashboard/settings',  '설정',       '⚙️')}
          {role === 'admin' && navLink('/dashboard/operators', '운영자 관리', '👤')}
          <hr className="my-2" />

          <button onClick={handleLogout}
            className="hidden md:flex w-full items-center gap-2 px-3 py-2.5 rounded-lg text-sm text-faint hover:text-live hover:bg-liveSoft">
            🚪 로그아웃
          </button>
        </nav>
      </aside>

      {/* Main */}
      <main className="flex-1 p-4 md:p-6 max-w-5xl">
        {viewer && (
          <div className="mb-4 bg-soft2 border border-line rounded-xl p-3 text-sm text-sub print:hidden">
            👀 <b className="text-body">보기 전용 계정</b>입니다. 화면은 모두 볼 수 있지만 저장·삭제·배정은 서버가 거절하고, PIN 은 보이지 않습니다.
          </div>
        )}
        {/* 대회 종류와 다른 메뉴 화면(북마크 등)으로 들어오면 안내 */}
        {((onTeamPath && eventType === 'individual') || (onIndivPath && eventType === 'team')) && (
          <div className="mb-4 bg-waitSoft border border-wait/30 rounded-xl p-3 text-sm text-wait">
            ⚠️ 지금 선택한 대회는 <b>{eventType === 'team' ? '단체전' : '개인전'}</b> 대회입니다.
            이 화면은 {onTeamPath ? '단체전' : '개인전'}용이라 내용이 비어 있거나 맞지 않을 수 있어요.{' '}
            <Link href={eventType === 'team' ? `/dashboard/teams/clubs?event_id=${eventId}` : '/dashboard/teams'} className="underline font-semibold">
              {eventType === 'team' ? '단체전 메뉴로' : '개인전 메뉴로'} 이동
            </Link>
          </div>
        )}
        {isOperator && isAdminOnlyPath(pathname) ? (
          <div className="bg-white rounded-2xl border border-line p-6 text-center max-w-md mx-auto mt-6">
            <div className="text-3xl mb-2">🔒</div>
            <p className="font-bold">메인 관리자만 쓰는 화면입니다</p>
            <p className="text-xs text-faint mt-1">조편성·본선·팀 관리·설정은 메인 관리자가 합니다. 코트 배정은 왼쪽 메뉴에서 할 수 있습니다.</p>
            <Link href="/dashboard/courts" className="inline-block mt-4 text-sm font-bold text-accent underline">🏟 코트 배정으로</Link>
          </div>
        ) : children}
      </main>
    </div>
  )
}
