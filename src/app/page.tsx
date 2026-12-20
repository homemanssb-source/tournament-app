'use client'
import { useState, useEffect } from 'react'
import { ifVisible } from '@/lib/polling'
import Link from 'next/link'
import { supabase } from '@/lib/supabase'
import { TEST_EVENT_PREFIX } from '@/components/useEventSelect'
import Icon from '@/components/Icon'
import { useBigText } from '@/lib/big-text'

const DAY_LABELS = ['일', '월', '화', '수', '목', '금', '토']

// 앱A (jeju-tennis-app) 외부 링크
const APP_A_BASE = 'https://jeju-tennis-app.vercel.app'
const QUICK_LINKS = [
  { href: `${APP_A_BASE}/notice`, title: '공지사항', icon: 'megaphone' },
  { href: `${APP_A_BASE}/apply`,  title: '신청 확인', icon: 'clipboard' },
  { href: `${APP_A_BASE}/search`, title: '선수 조회', icon: 'search' },
]

// ── 유틸 ────────────────────────────────────────────────────
function formatEventDate(ymd: string | null | undefined): string {
  if (!ymd) return ''
  const d = new Date(ymd + 'T00:00:00')
  const day = isNaN(d.getTime()) ? '' : ` (${DAY_LABELS[d.getDay()]})`
  return ymd.replaceAll('-', '.') + day
}

function daysUntil(ymd: string): number {
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const target = new Date(ymd + 'T00:00:00')
  return Math.ceil((target.getTime() - today.getTime()) / 86400000)
}

function ddayLabel(ymd: string): string {
  const n = daysUntil(ymd)
  if (n <= 0) return 'D-DAY'
  return `D-${n}`
}

// ── 타입 ────────────────────────────────────────────────────
interface EventInfo {
  id: string
  name: string
  date: string
  event_type: 'individual' | 'team'
}

interface Stats {
  inProgress: number
  activeCourts: number
  totalCourts: number
  totalTeams: number
}

type PageState =
  | { kind: 'live'; event: EventInfo }
  | { kind: 'upcoming'; event: EventInfo }
  | { kind: 'standby' }

// ── 페이지 ──────────────────────────────────────────────────
export default function HomePage() {
  const [state, setState] = useState<PageState>({ kind: 'standby' })
  const [stats, setStats] = useState<Stats>({ inProgress: 0, activeCourts: 0, totalCourts: 0, totalTeams: 0 })
  const [statsLoading, setStatsLoading] = useState(true)
  const [sheetOpen, setSheetOpen] = useState(false)
  const [bigText, toggleBigText] = useBigText()

  // 이벤트 + 통계 조회
  useEffect(() => {
    let cancelled = false

    async function load() {
      try {
        // ✅ 가장 가까운 대회 — 대시보드의 '공개/비공개(status)'나 대회 선택과 상관없이 날짜 기준
        //    1) 오늘 대회 → 진행 중   2) 앞으로(끝나지 않은) 가장 빠른 대회 → 예정   3) 없으면 대기 화면
        //    (예전엔 status='active' 대회를 먼저 보여 줘서, 대회를 열거나 테스트 대회가 생기면 메인이 바뀌었음)
        const today = new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10)
        const { data: evRows } = await supabase
          .from('events')
          .select('id, name, date, event_type, status')
          .gte('date', today)
          .order('date', { ascending: true })

        if (cancelled) return

        const list = ((evRows || []) as (EventInfo & { status?: string })[]).filter(e => !e.name?.startsWith(TEST_EVENT_PREFIX))
        const todays = list.filter(e => e.date === today)
        if (todays.length > 0) {
          setState({ kind: 'live', event: todays[0] })
          await loadStats(todays.map(e => e.id))
          return
        }
        const next = list.find(e => e.status !== 'completed')
        if (next) {
          setState({ kind: 'upcoming', event: next })
          await loadStats([next.id])   // ✅ 다가오는 대회도 참가팀/코트 통계 표시
          return
        }

        // 3) Standby
        setState({ kind: 'standby' })
        setStatsLoading(false)
      } catch (e) {
        console.error('home load error', e)
        if (!cancelled) setStatsLoading(false)
      }
    }

    async function loadStats(eventIds: string[]) {
      try {
        const [
          { count: matchInProgress },
          { count: tieInProgress },
          { data: courtMatches },
          { count: totalTeams },
          { data: venues },
        ] = await Promise.all([
          supabase.from('matches').select('*', { count: 'exact', head: true })
            .in('event_id', eventIds).eq('status', 'IN_PROGRESS'),
          supabase.from('ties').select('*', { count: 'exact', head: true })
            .in('event_id', eventIds).eq('status', 'in_progress'),
          supabase.from('matches').select('court')
            .in('event_id', eventIds).eq('status', 'IN_PROGRESS').not('court', 'is', null),
          supabase.from('teams').select('*', { count: 'exact', head: true })
            .in('event_id', eventIds),
          supabase.from('venues').select('court_count').in('event_id', eventIds),
        ])

        if (cancelled) return

        const activeCourts = new Set((courtMatches ?? []).map((m: any) => m.court)).size
        const totalCourts = (venues ?? []).reduce((s: number, v: any) => s + (v.court_count || 0), 0)
        setStats({
          inProgress: (matchInProgress ?? 0) + (tieInProgress ?? 0),
          activeCourts,
          totalCourts,
          totalTeams: totalTeams ?? 0,
        })
      } catch (e) {
        console.error('stats load error', e)
      } finally {
        if (!cancelled) setStatsLoading(false)
      }
    }

    load()
    const iv = setInterval(ifVisible(load), 30000)
    return () => {
      cancelled = true
      clearInterval(iv)
    }
  }, [])

  // 바텀시트: ESC + body scroll lock
  useEffect(() => {
    if (!sheetOpen) return
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setSheetOpen(false)
    }
    document.addEventListener('keydown', onKey)
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = prevOverflow
    }
  }, [sheetOpen])

  const currentEvent =
    state.kind === 'live' || state.kind === 'upcoming' ? state.event : null

  const statItems = [
    { label: '진행 경기', value: String(stats.inProgress), total: '' },
    {
      label: state.kind === 'live' ? '사용 코트' : '코트',
      value: state.kind === 'live' || stats.totalCourts === 0 ? String(stats.activeCourts) : String(stats.totalCourts),
      total: state.kind === 'live' && stats.totalCourts > 0 ? ` / ${stats.totalCourts}` : '',
    },
    { label: '참가팀', value: String(stats.totalTeams), total: '' },
  ]

  return (
    <div className="min-h-screen bg-page text-body">
      {/* 1) 헤더 — 제주시테니스앱과 같은 로고 */}
      <header className="max-w-lg mx-auto flex items-center gap-2.5 pl-5 pr-3.5 pt-[18px] pb-3">
        <h1 className="flex-1 min-w-0 m-0">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/jta-logo.png" alt="제주시테니스협회" width={394} height={269}
            className="block h-[60px] w-auto mix-blend-multiply" />
        </h1>
        <span className="shrink-0 text-[13px] font-extrabold text-ink bg-soft2 rounded-full px-[11px] py-[5px]">대회 진행</span>
        <button type="button" onClick={toggleBigText} aria-pressed={bigText} aria-label="글씨 크게 보기"
          className={`press shrink-0 w-12 h-12 rounded-full border text-[17px] font-extrabold ${
            bigText ? 'bg-ink border-ink text-ball' : 'bg-white border-line text-body'}`}>
          가<sup className="text-[12px] ml-px">+</sup>
        </button>
      </header>

      <main className="max-w-lg mx-auto px-4 pb-7">
        {/* 2) 대회 카드 */}
        <section className="relative overflow-hidden bg-ink text-white rounded-3xl px-[18px] pt-[18px] pb-4">
          <svg className="absolute -right-[34px] -top-[54px] text-white/[0.07] pointer-events-none" width="200" height="200"
            viewBox="0 0 230 230" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <rect x="30" y="30" width="170" height="170" /><path d="M30 115h170M72 30v170M158 30v170M72 115h86" />
          </svg>

          {currentEvent ? (
            <>
              <div className="relative flex items-center gap-2">
                {state.kind === 'live' ? (
                  <span className="inline-flex items-center gap-1.5 text-[13px] font-extrabold px-[11px] py-1 rounded-full bg-white text-live">
                    <span className="w-2 h-2 rounded-full bg-live animate-pulse" />진행 중
                  </span>
                ) : (
                  <span className="inline-flex text-[13px] font-extrabold px-[11px] py-1 rounded-full bg-ball text-ink">대회 예정</span>
                )}
                {state.kind === 'upcoming' && (
                  <span className="tnum ml-auto text-2xl leading-none font-black tracking-tight text-ball">
                    {ddayLabel(currentEvent.date)}
                  </span>
                )}
              </div>
              <h2 className="relative mt-3 text-[22px] leading-tight font-extrabold tracking-tight break-keep">
                {currentEvent.name}
              </h2>
              <p className="tnum relative mt-[5px] text-[15px] text-white/80">
                {currentEvent.event_type === 'team' ? '단체전' : '개인전'} · {formatEventDate(currentEvent.date)}
              </p>
              <div className="tnum relative grid grid-cols-3 mt-4 pt-3.5 border-t border-white/[0.16]">
                {statItems.map((s, i) => (
                  <div key={s.label} className={i > 0 ? 'border-l border-white/[0.16] pl-3.5' : ''}>
                    <span className="block text-[13px] font-semibold text-white/70">{s.label}</span>
                    <b className="block mt-0.5 text-[26px] leading-tight font-black tracking-tight">
                      {statsLoading ? '·' : s.value}
                      {!statsLoading && s.total && <small className="text-[15px] font-bold text-white/60">{s.total}</small>}
                    </b>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <>
              <h2 className="relative text-[22px] leading-tight font-extrabold tracking-tight break-keep">
                다음 대회를 기다리고 있습니다
              </h2>
              <p className="relative mt-[5px] text-[15px] text-white/80">대회가 등록되면 여기에 표시됩니다.</p>
            </>
          )}
        </section>

        {/* 3) 대회 당일에만: 코트 현황 바로가기 */}
        {state.kind === 'live' && (
          <MenuCard href={`/events/${state.event.id}?tab=courts`} icon="court" lime
            title="코트 현황" desc="지금 어느 코트에서 누가 치는지" />
        )}

        {/* 4) 메뉴 */}
        <MenuCard href="/events" icon="bracket" title="대회 목록" desc="조편성 · 토너먼트 · 경기 결과" />
        <MenuCard href="/pin" icon="ball" title="내 경기" desc="점수 입력 · 알림 받기 · 오더 제출" />

        {/* 5) 회원 서비스 (제주시테니스앱으로 이동) */}
        <h2 className="mt-[26px] mb-2.5 pl-1 text-[19px] font-extrabold tracking-tight text-ink">회원 서비스</h2>
        <div className="grid grid-cols-3 gap-2">
          {QUICK_LINKS.map(link => (
            <a key={link.href} href={link.href} target="_blank" rel="noopener noreferrer"
              className="press relative min-h-[100px] bg-white rounded-[20px] px-0.5 pt-3.5 pb-3 flex flex-col items-center gap-2">
              <Icon name="arrowUpRight" size={14} className="absolute top-[9px] right-[9px] text-faint" />
              <span className="w-12 h-12 rounded-full bg-soft2 text-ink flex items-center justify-center">
                <Icon name={link.icon} size={23} />
              </span>
              <span className="text-[14.5px] leading-tight font-bold tracking-tight text-body">{link.title}</span>
            </a>
          ))}
        </div>
        <p className="mt-2 mx-1 text-[13px] text-faint">제주시테니스앱으로 이동합니다.</p>

        {/* 6) 푸터 — 운영자 메뉴는 회원 눈에 띄지 않게 옅은 점 세 개 */}
        <div className="mt-[30px] flex flex-col items-center gap-3.5">
          <button type="button" onClick={() => setSheetOpen(true)} aria-label="메뉴"
            className="w-11 h-11 flex items-center justify-center gap-1">
            {[0, 1, 2].map(i => <span key={i} className="w-[3px] h-[3px] rounded-full bg-[#c3ccc6]" />)}
          </button>
          <div className="text-[11px] text-faint tracking-[0.2em] font-bold">JEJUSI TENNIS ASSOCIATION</div>
        </div>
      </main>

      {/* 운영자 바텀시트 */}
      {sheetOpen && <AdminSheet onClose={() => setSheetOpen(false)} />}

      <style jsx global>{`
        @keyframes fadeIn {
          from { opacity: 0; }
          to { opacity: 1; }
        }
        @keyframes slideUpSheet {
          from { transform: translate(-50%, 100%); }
          to { transform: translate(-50%, 0); }
        }
      `}</style>
    </div>
  )
}

// ── 메뉴 카드 ──────────────────────────────────────────────
function MenuCard({ href, icon, title, desc, lime }: {
  href: string; icon: string; title: string; desc: string; lime?: boolean
}) {
  return (
    <Link href={href}
      className={`press mt-2 flex items-center gap-[13px] min-h-[80px] px-3.5 py-[13px] rounded-[20px] ${lime ? 'bg-ball' : 'bg-white'}`}>
      <span className="shrink-0 w-[50px] h-[50px] rounded-full bg-ink text-ball flex items-center justify-center">
        <Icon name={icon} size={24} />
      </span>
      <span className="flex-1 min-w-0">
        <b className="block text-[19px] leading-tight font-extrabold tracking-tight text-body">{title}</b>
        <span className={`block mt-px text-sm ${lime ? 'text-ink/75 font-semibold' : 'text-sub'}`}>{desc}</span>
      </span>
      <Icon name="chevron" size={18} className={lime ? 'text-ink' : 'text-faint'} />
    </Link>
  )
}

// ── 운영자 바텀시트 ────────────────────────────────────────
const ADMIN_MENUS: { href: string; title: string; desc: string; icon: string }[] = [
  { href: '/venue', title: '현장 경기관리', desc: '경기장 PIN으로 코트 보기 · 점수 입력', icon: 'court' },
  { href: '/admin-pin', title: '관리자 모드', desc: '마스터 PIN으로 점수 조정 · 코트 배정', icon: 'key' },
  { href: '/dashboard', title: '대회 운영 대시보드', desc: '팀 관리 · 조편성 · 전체 관리', icon: 'monitor' },
]

function AdminSheet({ onClose }: { onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label="운영자 전용">
      <div onClick={onClose} className="absolute inset-0 bg-[rgba(8,20,15,0.5)]"
        style={{ animation: 'fadeIn 0.25s ease-out' }} />
      <div className="absolute bottom-0 left-1/2 w-full max-w-lg bg-white rounded-t-[26px] px-[18px] pt-2.5 pb-7"
        style={{ transform: 'translate(-50%, 0)', animation: 'slideUpSheet 0.3s cubic-bezier(0.32, 0.72, 0, 1)' }}>
        <div className="w-10 h-1 rounded-full bg-line mx-auto mb-3.5" />
        <h3 className="text-[17px] font-extrabold text-body mx-0.5 mb-1.5">운영자 전용</h3>

        {ADMIN_MENUS.map(m => (
          <Link key={m.href} href={m.href} onClick={onClose}
            className="flex items-center gap-3 min-h-[66px] px-0.5 py-2 border-b border-line">
            <span className="shrink-0 w-[42px] h-[42px] rounded-full bg-soft2 text-ink flex items-center justify-center">
              <Icon name={m.icon} size={22} />
            </span>
            <span className="flex-1 min-w-0">
              <b className="block text-base font-bold text-body">{m.title}</b>
              <span className="block text-[13.5px] text-sub">{m.desc}</span>
            </span>
            <Icon name="chevron" size={18} className="text-faint" />
          </Link>
        ))}

        <button type="button" onClick={onClose}
          className="w-full min-h-[52px] mt-4 rounded-2xl bg-page text-sub text-base font-bold">
          닫기
        </button>
      </div>
    </div>
  )
}
