'use client'
import { useEffect, useState } from 'react'
import Link from 'next/link'
import Icon from '@/components/Icon'
import { useBigText } from '@/lib/big-text'
import { supabase } from '@/lib/supabase'

interface DivSlim {
  id: string
  name: string
  match_date: string | null
  sort_order: number
}

interface EventWithDivs {
  id: string
  name: string
  date: string
  location: string
  status: string
  event_type: string | null
  divisions: DivSlim[]
}

interface EventCardItem {
  event: EventWithDivs
  date: string | null
  divisions: DivSlim[]
  isMultiDay: boolean
}

function fmtDate(d: string) {
  const dt = new Date(d + 'T00:00:00')
  return `${dt.getMonth() + 1}월 ${dt.getDate()}일`
}

function splitEventToCards(e: EventWithDivs): EventCardItem[] {
  const dated = e.divisions.filter(d => d.match_date)
  const uniqueDates = [...new Set(dated.map(d => d.match_date!))].sort()
  if (uniqueDates.length > 1) {
    return uniqueDates.map(date => ({
      event: e, date,
      divisions: dated.filter(d => d.match_date === date),
      isMultiDay: true,
    }))
  }
  return [{ event: e, date: uniqueDates[0] || null, divisions: e.divisions, isMultiDay: false }]
}

export default function EventsPage() {
  const [events, setEvents] = useState<EventWithDivs[]>([])
  const [loading, setLoading] = useState(true)
  useBigText()   // 첫 화면에서 켠 '글씨 크게 보기' 유지

  useEffect(() => {
    supabase
      .from('events')
      .select('*, divisions(id, name, match_date, sort_order)')
      .order('date', { ascending: false })
      .then(({ data }) => {
        const evs = (data || []).map((e: any) => ({
          ...e,
          divisions: (e.divisions || []).sort((a: DivSlim, b: DivSlim) => a.sort_order - b.sort_order),
        }))
        setEvents(evs)
        setLoading(false)
      })
  }, [])

  const cards: EventCardItem[] = events.flatMap(e => splitEventToCards(e))

  return (
    <div className="min-h-screen bg-page text-body">
      <header className="bg-ink text-white sticky top-0 z-10">
        <div className="max-w-2xl mx-auto pl-2 pr-4 py-2.5 flex items-center gap-1">
          <Link href="/" aria-label="뒤로" className="w-11 h-11 flex items-center justify-center rounded-full">
            <Icon name="chevronLeft" size={20} />
          </Link>
          <h1 className="text-lg font-extrabold tracking-tight">대회 목록</h1>
        </div>
      </header>

      <main className="max-w-2xl mx-auto px-4 pt-4 pb-8">
        {loading ? (
          <p className="text-center py-20 text-faint">불러오는 중...</p>
        ) : cards.length === 0 ? (
          <p className="text-center py-20 text-faint">등록된 대회가 없습니다.</p>
        ) : (
          <div className="space-y-2">
            {cards.map((item, idx) => {
              const e = item.event
              const isPreparing = e.status === 'preparing'
              const isActive = e.status === 'active'
              const isCompleted = e.status === 'completed'
              const detailHref = item.date
                ? `/events/${e.id}?date=${item.date}`
                : `/events/${e.id}`

              // 표시할 날짜
              const displayDate = item.isMultiDay && item.date
                ? fmtDate(item.date)
                : e.date

              // 상태 뱃지 (진행중 카드는 녹색 바탕이라 흰 뱃지)
              const tag = 'text-[12.5px] font-extrabold px-[9px] py-[3px] rounded-full whitespace-nowrap'
              const statusBadge = isActive
                ? <span className={`${tag} bg-white text-live`}>진행중</span>
                : isCompleted
                  ? <span className={`${tag} bg-soft2 text-ink`}>완료</span>
                  : isPreparing
                    ? <span className={`${tag} bg-page text-faint`}>준비중</span>
                    : <span className={`${tag} bg-waitSoft text-wait`}>준비중</span>

              const typeLabel = e.event_type === 'both' ? '개인+단체'
                : e.event_type === 'team' ? '단체전'
                : e.event_type === 'individual' ? '개인전'
                : null

              const cardInner = (
                <div className="flex items-center gap-2.5">
                  <div className="flex-1 min-w-0">
                    {/* 상태 · 종목 */}
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {statusBadge}
                      {typeLabel && (
                        <span className={`${tag} ${isActive ? 'bg-white/[0.16] text-white' : 'bg-page text-sub'}`}>{typeLabel}</span>
                      )}
                    </div>

                    {/* 대회명 */}
                    <h2 className="mt-[7px] text-[17.5px] leading-snug font-extrabold tracking-tight break-keep">
                      {e.name}
                    </h2>

                    {/* 날짜 · 장소 */}
                    <p className={`tnum mt-0.5 text-[14.5px] ${isActive ? 'text-white/80' : 'text-sub'}`}>
                      {displayDate}{e.location ? ` · ${e.location}` : ''}
                    </p>

                    {/* 부서 태그 */}
                    {item.divisions.length > 0 && (
                      <div className="flex flex-wrap gap-[5px] mt-[9px]">
                        {item.divisions.map(d => (
                          <span key={d.id} className={`text-[13px] font-semibold px-2.5 py-[3px] rounded-full ${
                            isActive ? 'bg-white/[0.14] text-white' : 'bg-soft2 text-ink'
                          }`}>
                            {d.name}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* 오른쪽: 화살표 (준비중은 자물쇠) */}
                  <Icon name={isPreparing ? 'lock' : 'chevron'} size={18}
                    className={isActive ? 'text-ball' : 'text-faint'} />
                </div>
              )

              if (isPreparing) {
                return (
                  <div key={`${e.id}-${item.date || idx}`}
                    className="bg-white rounded-[20px] pl-4 pr-3 py-3.5 opacity-60 cursor-not-allowed">
                    {cardInner}
                  </div>
                )
              }

              return (
                <Link key={`${e.id}-${item.date || idx}`} href={detailHref}
                  className={`press block rounded-[20px] pl-4 pr-3 py-3.5 ${isActive ? 'bg-ink text-white' : 'bg-white'}`}>
                  {cardInner}
                </Link>
              )
            })}
          </div>
        )}
      </main>
    </div>
  )
}
