// src/app/dashboard/precheck/page.tsx
// 대회 전 점검 — 보기 전용. 문제를 보여주고 고칠 화면으로 보내기만 한다 (여기서는 아무것도 고치지 않음).
'use client'
import { useState, useEffect, useCallback } from 'react'
import Link from 'next/link'
import { useEventId } from '@/components/useDashboard'
import { authHeaders } from '@/lib/auth-headers'
import type { CheckItem, CheckLevel } from '@/lib/precheck'

type Result = {
  event: { id: string; name: string | null; date: string | null; event_type: string | null; status: string | null }
  summary: { fail: number; warn: number; ok: number }
  items: CheckItem[]
  checked_at: string
}

const ORDER: CheckLevel[] = ['fail', 'warn', 'info', 'ok']
const MARK: Record<CheckLevel, { ch: string; cls: string; label: string }> = {
  fail: { ch: '!', cls: 'bg-live text-white', label: '꼭 고칠 것' },
  warn: { ch: '?', cls: 'bg-wait text-white', label: '확인할 것' },
  info: { ch: 'i', cls: 'bg-soft2 text-sub', label: '참고' },
  ok:   { ch: '✓', cls: 'bg-soft2 text-accent', label: '통과' },
}
const LIST_SHOWN = 5

function Row({ item }: { item: CheckItem }) {
  const [open, setOpen] = useState(false)
  const m = MARK[item.level]
  const list = item.list || []
  const shown = open ? list : list.slice(0, LIST_SHOWN)
  return (
    <div className="flex gap-3 px-4 py-3 border-t border-line">
      <span aria-label={m.label} className={`mt-0.5 w-5 h-5 shrink-0 rounded-full text-xs font-bold flex items-center justify-center ${m.cls}`}>{m.ch}</span>
      <div className="flex-1 min-w-0">
        <div className={`text-sm ${item.level === 'fail' ? 'font-bold text-body' : item.level === 'warn' ? 'font-semibold text-body' : 'text-sub'}`}>{item.title}</div>
        {item.detail && <div className="text-xs text-sub mt-0.5">{item.detail}</div>}
        {shown.length > 0 && (
          <ul className="mt-1.5 space-y-0.5">
            {shown.map((t, i) => <li key={i} className="text-xs text-sub break-words">· {t}</li>)}
          </ul>
        )}
        {list.length > LIST_SHOWN && (
          <button onClick={() => setOpen(!open)} className="mt-1 text-xs text-accent font-semibold py-1">
            {open ? '접기' : `나머지 ${list.length - LIST_SHOWN}개 더 보기`}
          </button>
        )}
      </div>
      {item.href && (
        <Link href={item.href} className="shrink-0 self-start text-xs font-semibold text-accent border border-line rounded-lg px-2.5 py-1.5 hover:bg-soft whitespace-nowrap">
          {item.hrefLabel || '바로가기'}
        </Link>
      )}
    </div>
  )
}

function Group({ name, items }: { name: string; items: CheckItem[] }) {
  const [showOk, setShowOk] = useState(false)
  const sorted = [...items].sort((a, b) => ORDER.indexOf(a.level) - ORDER.indexOf(b.level))
  const main = sorted.filter(i => i.level !== 'ok')
  const oks = sorted.filter(i => i.level === 'ok')
  const bad = items.filter(i => i.level === 'fail').length, warn = items.filter(i => i.level === 'warn').length
  return (
    <section className="bg-white border border-line rounded-xl overflow-hidden">
      <div className="flex items-center justify-between gap-2 px-4 py-2.5 bg-soft">
        <h2 className="text-sm font-bold text-body">{name}</h2>
        <div className="flex gap-1.5 text-xs font-semibold">
          {bad > 0 && <span className="px-2 py-0.5 rounded-full bg-liveSoft text-live">고칠 것 {bad}</span>}
          {warn > 0 && <span className="px-2 py-0.5 rounded-full bg-waitSoft text-wait">확인 {warn}</span>}
          {bad === 0 && warn === 0 && <span className="px-2 py-0.5 rounded-full bg-soft2 text-accent">이상 없음</span>}
        </div>
      </div>
      {main.map((it, i) => <Row key={i} item={it} />)}
      {oks.length > 0 && (
        <>
          <button onClick={() => setShowOk(!showOk)}
            className="w-full flex items-center gap-3 px-4 py-3 border-t border-line text-left hover:bg-soft">
            <span className={`w-5 h-5 shrink-0 rounded-full text-xs font-bold flex items-center justify-center ${MARK.ok.cls}`}>✓</span>
            <span className="flex-1 text-sm text-sub">통과 {oks.length}건</span>
            <span className="text-xs text-faint">{showOk ? '접기 ▲' : '보기 ▼'}</span>
          </button>
          {showOk && oks.map((it, i) => <Row key={i} item={it} />)}
        </>
      )}
    </section>
  )
}

export default function PrecheckPage() {
  const eventId = useEventId()
  const [res, setRes] = useState<Result | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const run = useCallback(async () => {
    if (!eventId) return
    setLoading(true); setError('')
    try {
      const r = await fetch(`/api/admin/precheck?event_id=${eventId}`, { headers: await authHeaders(), cache: 'no-store' })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(j.error || '점검을 불러오지 못했습니다.')
      setRes(j)
    } catch (e: any) {
      setError(e?.message || '점검을 불러오지 못했습니다.'); setRes(null)
    } finally { setLoading(false) }
  }, [eventId])

  useEffect(() => { setRes(null); run() }, [run])

  const groups: string[] = []
  for (const it of res?.items || []) if (!groups.includes(it.group)) groups.push(it.group)
  const time = res ? new Date(res.checked_at).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' }) : ''

  return (
    <div className="max-w-3xl mx-auto space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-bold text-body">대회 전 점검</h1>
          <p className="text-sm text-sub mt-0.5 break-words">
            {res ? `${res.event.name || ''}${res.event.date ? ' · ' + Number(res.event.date.slice(5, 7)) + '월 ' + Number(res.event.date.slice(8, 10)) + '일' : ''} · ${time} 점검` : '선택한 대회의 명단·조·대진·코트·알림을 한 번에 살펴봅니다.'}
          </p>
        </div>
        <button onClick={run} disabled={loading || !eventId}
          className="shrink-0 px-4 py-2.5 rounded-lg bg-accent text-white text-sm font-bold disabled:opacity-50 whitespace-nowrap">
          {loading ? '점검 중…' : '다시 점검'}
        </button>
      </div>

      {error && <div className="rounded-xl bg-liveSoft text-live text-sm px-4 py-3">{error}</div>}
      {loading && !res && <div className="rounded-xl bg-white border border-line text-sm text-sub px-4 py-8 text-center">점검하는 중입니다…</div>}

      {res && (
        <>
          <div className="grid grid-cols-3 gap-3">
            <div className={`rounded-xl px-4 py-3 ${res.summary.fail ? 'bg-liveSoft' : 'bg-soft2'}`}>
              <div className={`text-xs font-semibold ${res.summary.fail ? 'text-live' : 'text-sub'}`}>꼭 고칠 것</div>
              <div className={`text-2xl font-bold tnum ${res.summary.fail ? 'text-live' : 'text-sub'}`}>{res.summary.fail}</div>
            </div>
            <div className={`rounded-xl px-4 py-3 ${res.summary.warn ? 'bg-waitSoft' : 'bg-soft2'}`}>
              <div className={`text-xs font-semibold ${res.summary.warn ? 'text-wait' : 'text-sub'}`}>확인할 것</div>
              <div className={`text-2xl font-bold tnum ${res.summary.warn ? 'text-wait' : 'text-sub'}`}>{res.summary.warn}</div>
            </div>
            <div className="rounded-xl px-4 py-3 bg-soft2">
              <div className="text-xs font-semibold text-accent">통과</div>
              <div className="text-2xl font-bold tnum text-accent">{res.summary.ok}</div>
            </div>
          </div>

          {groups.map(g => <Group key={g} name={g} items={res.items.filter(i => i.group === g)} />)}

          <p className="text-xs text-faint leading-relaxed">
            이 화면은 보기만 합니다. 여기서 바뀌는 것은 없고, 고칠 때는 오른쪽 버튼으로 해당 화면에 가서 고친 뒤 [다시 점검]을 눌러 주세요.
            대회가 끝난 뒤에는 기권 팀 등이 문제로 보일 수 있습니다.
          </p>
        </>
      )}
    </div>
  )
}
