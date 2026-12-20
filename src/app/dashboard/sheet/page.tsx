// src/app/dashboard/sheet/page.tsx
// 순서표·공지 — 보기·복사·인쇄만 한다 (여기서는 아무것도 고치지 않음).
// 참가자용이라 시간표가 아닌 "순서표": 코트마다 몇 번째 경기인지만 적는다.
'use client'
import { useState, useEffect, useCallback, useMemo } from 'react'
import { supabase } from '@/lib/supabase'
import { useEventId } from '@/components/useDashboard'
import { authHeaders } from '@/lib/auth-headers'
import { groupPlaceholders, tieGroupPlaceholders } from '@/lib/tournament'
import { buildSheet, buildPlayerRows, sheetText, playerText, noticeText, courtNumToName, roundLabel, type SheetRaw } from '@/lib/order-sheet'

const TIE_ST: Record<string, SheetRaw['status']> = { pending: 'PENDING', lineup_phase: 'PENDING', in_progress: 'IN_PROGRESS', completed: 'FINISHED', bye: 'FINISHED' }
const dayLabel = (d: string | null) => d ? `${Number(d.slice(5, 7))}월 ${Number(d.slice(8, 10))}일` : ''
const hm = (t: string | null | undefined) => t ? String(t).slice(0, 5) : ''

type Tab = 'courts' | 'players' | 'notice' | 'push'

export default function SheetPage() {
  const eventId = useEventId()
  const [event, setEvent] = useState<any>(null)
  const [raw, setRaw] = useState<SheetRaw[]>([])
  const [dates, setDates] = useState<string[]>([])
  const [date, setDate] = useState<string>('')
  const [tab, setTab] = useState<Tab>('courts')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState('')
  const [q, setQ] = useState('')
  const [pushOff, setPushOff] = useState<string[] | null>(null)   // null = 못 읽음(메인 관리자 전용)
  const [arrive, setArrive] = useState('')
  const [notice, setNotice] = useState('')
  const [noticeTouched, setNoticeTouched] = useState(false)

  const load = useCallback(async () => {
    if (!eventId) return
    setLoading(true); setError('')
    const [evRes, mRes, tRes, dRes, vRes, gRes] = await Promise.all([
      supabase.from('events').select('id, name, date, location, start_time, event_type').eq('id', eventId).maybeSingle(),
      supabase.from('v_matches_with_teams').select('*').eq('event_id', eventId),
      supabase.from('ties').select('*, club_a:clubs!ties_club_a_id_fkey(name), club_b:clubs!ties_club_b_id_fkey(name)').eq('event_id', eventId),
      supabase.from('divisions').select('id, name, match_date').eq('event_id', eventId),
      supabase.from('venues').select('id, short_name, name, court_count, start_time').eq('event_id', eventId).order('created_at'),
      supabase.from('groups').select('id, group_label').eq('event_id', eventId),
    ])
    if (evRes.error || mRes.error || tRes.error) { setError('자료를 불러오지 못했습니다. 잠시 뒤 다시 눌러 주세요.'); setLoading(false); return }
    const ev = evRes.data as any
    const divs = (dRes.data || []) as any[]
    const divName: Record<string, string> = {}, divDate: Record<string, string | null> = {}
    for (const d of divs) { divName[d.id] = d.name; divDate[d.id] = d.match_date || ev?.date || null }
    const grp: Record<string, string> = {}
    for (const g of (gRes.data || []) as any[]) if (g.group_label) grp[g.id] = g.group_label
    const venues = (vRes.data || []) as any[]

    const ms = ((mRes.data || []) as any[]).filter(m => m.score !== 'BYE')
    const ph = groupPlaceholders(ms as any)
    const ts = ((tRes.data || []) as any[]).filter(t => !t.is_bye)
    const tph = tieGroupPlaceholders(ts as any)
    const list: SheetRaw[] = [
      ...ms.map((m, i): SheetRaw => ({
        id: m.id, court: m.court || null, court_order: m.court_order ?? null, fallbackOrder: m.slot ?? i,
        status: m.status === 'FINISHED' ? 'FINISHED' : m.status === 'IN_PROGRESS' ? 'IN_PROGRESS' : 'PENDING',
        division: m.division_name || divName[m.division_id] || '',
        stageLabel: m.stage === 'GROUP' ? (m.group_label || '예선') : roundLabel(m.round),
        a: ph[m.id]?.a ?? m.team_a_name ?? null, b: ph[m.id]?.b ?? m.team_b_name ?? null,
        aId: ph[m.id]?.a ? null : (m.team_a_id || null), bId: ph[m.id]?.b ? null : (m.team_b_id || null),
        date: divDate[m.division_id] ?? ev?.date ?? null,
      })),
      ...ts.map((t): SheetRaw => ({
        id: 'tie_' + t.id, court: t.court_number != null ? courtNumToName(venues, t.court_number) : null,
        court_order: t.court_order ?? null, fallbackOrder: t.tie_order ?? 0, status: TIE_ST[t.status] || 'PENDING',
        division: divName[t.division_id] || '단체전',
        stageLabel: roundLabel(t.round, t.round === 'group' && t.group_id ? grp[t.group_id] : null),
        a: tph[t.id]?.a ?? t.club_a?.name ?? t.qualifier_label_a ?? null, b: tph[t.id]?.b ?? t.club_b?.name ?? t.qualifier_label_b ?? null,
        aId: tph[t.id]?.a ? null : (t.club_a_id || null), bId: tph[t.id]?.b ? null : (t.club_b_id || null),
        date: divDate[t.division_id] ?? ev?.date ?? null,
      })),
    ]
    const ds = [...new Set(list.map(r => r.date).filter(Boolean) as string[])].sort()
    setEvent({ ...ev, venueStart: hm(venues.find(v => v.start_time)?.start_time) })
    setRaw(list); setDates(ds)
    setDate(prev => (prev && ds.includes(prev)) ? prev : (ds.length > 1 ? ds[0] : ''))
    setLoading(false)

    // 알림 안 켠 팀: 메인 관리자만 (점검 API 가 PIN 표를 읽는 서버 전용이라)
    try {
      const r = await fetch(`/api/admin/precheck?event_id=${eventId}`, { headers: await authHeaders(), cache: 'no-store' })
      const j = await r.json().catch(() => ({}))
      setPushOff(r.ok && Array.isArray(j.push_off) ? j.push_off : null)
    } catch { setPushOff(null) }
  }, [eventId])

  useEffect(() => { setNoticeTouched(false); setArrive(''); load() }, [load])

  const sheet = useMemo(() => buildSheet(raw, date || null), [raw, date])
  const players = useMemo(() => buildPlayerRows(sheet.courts), [sheet])
  const title = `${event?.name || ''}${date ? ' ' + dayLabel(date) : ''}`
  const total = sheet.courts.reduce((n, c) => n + c.items.length, 0)
  const isTeam = event?.event_type === 'team'

  const autoNotice = useMemo(() => event ? noticeText({
    name: event.name || '', dateLabel: dayLabel(date || event.date), location: event.location || '',
    start: hm(event.start_time) || event.venueStart || '', arrive, isTeam,
    url: (typeof window !== 'undefined' ? window.location.origin : '') + '/pin',
  }) : '', [event, date, arrive, isTeam])
  useEffect(() => { if (!noticeTouched) setNotice(autoNotice) }, [autoNotice, noticeTouched])

  async function copy(key: string, text: string) {
    try { await navigator.clipboard.writeText(text); setCopied(key); setTimeout(() => setCopied(''), 2000) }
    catch { setError('복사하지 못했습니다. 글을 길게 눌러 직접 복사해 주세요.') }
  }
  const CopyBtn = ({ k, text, label = '복사' }: { k: string; text: string; label?: string }) => (
    <button onClick={() => copy(k, text)} className="px-3 py-2 rounded-lg bg-accent text-white text-sm font-bold whitespace-nowrap print:hidden">
      {copied === k ? '복사됨 ✓' : label}
    </button>
  )
  const shownPlayers = q.trim() ? players.filter(p => (p.name + ' ' + p.division).toLowerCase().includes(q.trim().toLowerCase())) : players

  const TABS: { key: Tab; label: string }[] = [
    { key: 'courts', label: '코트별 순서표' }, { key: 'players', label: isTeam ? '클럽별 안내' : '선수별 안내' },
    { key: 'notice', label: '공지 문구' }, { key: 'push', label: '알림 안 켠 팀' },
  ]

  return (
    <div className="max-w-4xl mx-auto space-y-4">
      <div className="flex items-start justify-between gap-3 print:hidden">
        <div className="min-w-0">
          <h1 className="text-xl font-bold text-body">순서표·공지</h1>
          <p className="text-sm text-sub mt-0.5">지금 코트 배정 그대로 순서표와 공지 글을 만듭니다. 보기·복사·인쇄만 하고 아무것도 바꾸지 않습니다.</p>
        </div>
        <button onClick={load} disabled={loading} className="shrink-0 px-4 py-2.5 rounded-lg border border-line bg-white text-sm font-bold disabled:opacity-50 whitespace-nowrap">
          {loading ? '불러오는 중…' : '새로 고침'}
        </button>
      </div>

      {error && <div className="rounded-xl bg-liveSoft text-live text-sm px-4 py-3 print:hidden">{error}</div>}

      <div className="flex flex-wrap items-center gap-2 print:hidden">
        {TABS.map(t => (
          <button key={t.key} onClick={() => setTab(t.key)}
            className={`px-3 py-2 rounded-lg text-sm font-semibold border ${tab === t.key ? 'bg-ink text-white border-ink' : 'bg-white text-sub border-line hover:bg-soft'}`}>
            {t.label}
          </button>
        ))}
        {dates.length > 1 && (
          <select value={date} onChange={e => setDate(e.target.value)} className="ml-auto border border-line rounded-lg px-2 py-2 text-sm bg-white">
            {dates.map(d => <option key={d} value={d}>{dayLabel(d)}</option>)}
            <option value="">전체 날짜</option>
          </select>
        )}
      </div>

      {!loading && (tab === 'courts' || tab === 'players') && total === 0 && (
        <div className="rounded-xl bg-white border border-line text-sm text-sub px-4 py-8 text-center">
          코트가 정해진 남은 경기가 없습니다. 코트 배정을 먼저 해 주세요.
        </div>
      )}

      {tab === 'courts' && total > 0 && (
        <section className="space-y-3">
          <div className="flex items-center justify-between gap-2 print:hidden">
            <p className="text-sm text-sub">코트 {sheet.courts.length}면 · 남은 경기 {total}개{sheet.noCourt > 0 && <span className="text-wait font-semibold"> · 코트 미정 {sheet.noCourt}개는 빠져 있습니다</span>}</p>
            <div className="flex gap-2">
              <button onClick={() => window.print()} className="px-3 py-2 rounded-lg border border-line bg-white text-sm font-bold">인쇄</button>
              <CopyBtn k="courts" text={sheetText(title, sheet.courts)} label="글로 복사" />
            </div>
          </div>
          <h2 className="hidden print:block text-lg font-bold">{title} — 코트별 경기 순서</h2>
          <div className="grid gap-3 md:grid-cols-2 print:grid-cols-2">
            {sheet.courts.map(c => (
              <div key={c.court} className="bg-white border border-line rounded-xl overflow-hidden break-inside-avoid">
                <div className="px-3 py-2 bg-soft font-bold text-sm text-body">{c.court} <span className="font-normal text-faint">· {c.items.length}경기</span></div>
                {c.items.map(it => (
                  <div key={it.id} className="flex gap-2 px-3 py-2 border-t border-line text-sm">
                    <span className="w-6 shrink-0 font-bold text-accent tnum">{it.order}</span>
                    <div className="min-w-0 flex-1">
                      <div className="text-xs text-faint">{it.division} {it.stageLabel}{it.playing && <span className="ml-1 text-live font-semibold">경기 중</span>}</div>
                      <div className="text-body break-words">{it.a} <span className="text-faint">vs</span> {it.b}</div>
                    </div>
                  </div>
                ))}
              </div>
            ))}
          </div>
          <p className="text-xs text-sub">※ 시간이 아니라 순서입니다. 앞 경기가 끝나면 바로 들어갑니다. 본선은 예선 결과가 나와야 이름이 채워집니다.</p>
        </section>
      )}

      {tab === 'players' && total > 0 && (
        <section className="space-y-3">
          <div className="flex items-center gap-2 print:hidden">
            <input value={q} onChange={e => setQ(e.target.value)} placeholder="이름·부서로 찾기" className="flex-1 border border-line rounded-lg px-3 py-2 text-sm" />
            <button onClick={() => window.print()} className="px-3 py-2 rounded-lg border border-line bg-white text-sm font-bold">인쇄</button>
            <CopyBtn k="players" text={playerText(title, shownPlayers)} label="글로 복사" />
          </div>
          <h2 className="hidden print:block text-lg font-bold">{title} — 내 경기 코트·순서</h2>
          <div className="bg-white border border-line rounded-xl overflow-hidden">
            {shownPlayers.map((p, i) => (
              <div key={i} className="flex flex-wrap gap-x-3 gap-y-0.5 px-3 py-2 border-t first:border-t-0 border-line text-sm">
                <span className="text-xs text-faint w-24 shrink-0 pt-0.5">{p.division}</span>
                <span className="font-semibold text-body flex-1 min-w-[140px] break-words">{p.name}</span>
                <span className="text-sub">{p.where.join(' · ')}</span>
              </div>
            ))}
            {shownPlayers.length === 0 && <div className="px-3 py-6 text-center text-sm text-sub">찾는 이름이 없습니다.</div>}
          </div>
          <p className="text-xs text-sub">※ 이름이 아직 안 정해진 본선 경기는 여기에 나오지 않습니다.</p>
        </section>
      )}

      {tab === 'notice' && (
        <section className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <label className="text-sm text-sub flex items-center gap-2">도착 시간
              <input value={arrive} onChange={e => { setArrive(e.target.value); setNoticeTouched(false) }} placeholder="예: 8시 30분"
                className="border border-line rounded-lg px-2 py-1.5 text-sm w-32" />
            </label>
            {noticeTouched && <button onClick={() => setNoticeTouched(false)} className="text-xs text-accent font-semibold underline">처음 글로 되돌리기</button>}
            <div className="ml-auto"><CopyBtn k="notice" text={notice} label="공지 복사" /></div>
          </div>
          <textarea value={notice} onChange={e => { setNotice(e.target.value); setNoticeTouched(true) }} rows={18}
            className="w-full border border-line rounded-xl px-3 py-3 text-sm leading-relaxed bg-white" />
          <p className="text-xs text-sub">글은 여기서 고쳐서 복사할 수 있습니다 (저장되지는 않습니다). 시작 시간은 설정의 대회 시작 시간에서 가져옵니다.</p>
        </section>
      )}

      {tab === 'push' && (
        <section className="space-y-3">
          {pushOff === null ? (
            <div className="rounded-xl bg-white border border-line text-sm text-sub px-4 py-8 text-center">알림 켠 팀 목록은 메인 관리자만 볼 수 있습니다.</div>
          ) : pushOff.length === 0 ? (
            <div className="rounded-xl bg-soft2 text-accent text-sm font-semibold px-4 py-6 text-center">모든 팀이 알림을 켰습니다.</div>
          ) : (
            <>
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm text-sub">아직 알림을 안 켠 {isTeam ? '클럽' : '팀'} <b className="text-body">{pushOff.length}</b> — 전날 단체방에 올려 켜 달라고 안내해 주세요.</p>
                <CopyBtn k="push" label="안내 글 복사"
                  text={`[${event?.name || ''}] 아래 분들은 아직 코트 차례 알림이 꺼져 있습니다.\n${(typeof window !== 'undefined' ? window.location.origin : '')}/pin 에서 PIN 입력 후 [알림 켜기]를 눌러 주세요.\n\n${pushOff.map(s => '· ' + s).join('\n')}`} />
              </div>
              <div className="bg-white border border-line rounded-xl px-4 py-3 text-sm text-body columns-1 md:columns-2 gap-6">
                {pushOff.map((s, i) => <div key={i} className="py-0.5 break-inside-avoid">· {s}</div>)}
              </div>
            </>
          )}
        </section>
      )}
    </div>
  )
}
