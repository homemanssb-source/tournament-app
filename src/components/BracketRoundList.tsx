'use client'
import { useEffect, useRef, useState } from 'react'

// ============================================================
// 폰용 본선 보기 — 한 번에 한 라운드, 경기마다 큰 글씨 카드 (보기 전용)
// 대진표(TournamentBracket)는 폰에서 글씨가 9~10px 이고 옆으로 길어 읽기 어렵다.
// 점수는 저장된 문자열 그대로 보여 준다 (팀별로 쪼개지 않음 — 방향 오해 방지).
// ============================================================

interface M {
  match_id?: string; round?: string; slot?: number
  team_a_id?: string; team_b_id?: string; team_a_name?: string; team_b_name?: string
  winner_team_id?: string; score?: string; status?: string; court?: string | null
  qualifier_label_a?: string; qualifier_label_b?: string
}

const ROUND_ORDER = ['128강', '64강', '32강', '16강', '8강', '4강', '결승', 'R128', 'R64', 'R32', 'R16', 'QF', 'SF', 'F']

function split(raw?: string): { names: string; clubs: string } {
  if (!raw || raw === 'TBD' || raw === 'BYE') return { names: '', clubs: '' }
  const ps = raw.split('/').map(p => {
    const m = p.trim().match(/^(.+?)\((.+)\)$/)
    return m ? { name: m[1].trim(), club: m[2].trim() } : { name: p.trim(), club: '' }
  })
  return {
    names: ps.map(p => p.name).join(' / '),
    clubs: [...new Set(ps.map(p => p.club).filter(Boolean))].join(' · '),
  }
}

export default function BracketRoundList({ matches }: { matches: M[] }) {
  const byRound = new Map<string, M[]>()
  for (const m of matches) {
    const r = m.round || ''
    if (!byRound.has(r)) byRound.set(r, [])
    byRound.get(r)!.push(m)
  }
  for (const arr of byRound.values()) arr.sort((a, b) => (a.slot || 0) - (b.slot || 0))
  const rounds = ROUND_ORDER.filter(r => byRound.has(r))

  const isBye = (m: M) => m.score === 'BYE'
  const real = (r: string) => (byRound.get(r) || []).filter(m => !isBye(m))
  // 처음 열 때: 아직 안 끝난 경기가 있는 가장 앞 라운드 (다 끝났으면 마지막 라운드)
  const firstOpen = rounds.find(r => real(r).some(m => m.status !== 'FINISHED')) ?? rounds[rounds.length - 1]

  const [picked, setPicked] = useState<string | null>(null)
  const key = rounds.join('|')
  useEffect(() => { setPicked(null) }, [key])   // 부서가 바뀌면 다시 고름
  const round = picked && byRound.has(picked) ? picked : firstOpen
  // 고른 라운드 단추가 줄 밖에 있으면 보이는 곳으로 (줄만 옆으로 움직임)
  const rowRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const row = rowRef.current
    const el = row?.querySelector<HTMLElement>('[data-on="1"]')
    if (row && el) row.scrollLeft = el.offsetLeft - row.offsetLeft - (row.clientWidth - el.offsetWidth) / 2
  }, [round, key])

  if (!rounds.length) return <p className="text-center py-10 text-faint text-sm">토너먼트 데이터가 없습니다.</p>

  const list = byRound.get(round) || []
  const rIdx = rounds.indexOf(round)
  const prev = rIdx > 0 ? rounds[rIdx - 1] : null

  // 아직 안 정해진 자리: "A조 1위" 같은 예선 표기, 없으면 "32강 5경기 승자"
  function pending(m: M, i: number, side: 'A' | 'B'): string {
    const label = side === 'A' ? m.qualifier_label_a : m.qualifier_label_b
    if (label) return label
    if (prev) {
      const n = i * 2 + (side === 'A' ? 1 : 2)
      if ((byRound.get(prev) || []).length >= n) return `${prev} ${n}경기 승자`
    }
    return '미정'
  }

  return (
    <div>
      <div ref={rowRef} className="flex gap-2 overflow-x-auto -mx-4 px-4 pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {rounds.map(r => {
          const rs = real(r)
          const fin = rs.filter(m => m.status === 'FINISHED').length
          const on = r === round
          return (
            <button key={r} onClick={() => setPicked(r)} data-on={on ? '1' : undefined}
              className={`shrink-0 whitespace-nowrap px-4 py-2.5 rounded-full text-sm font-semibold border ${
                on ? 'bg-ink text-white border-ink' : 'bg-white text-sub border-line'
              }`}>
              {r}
              <span className={`ml-1.5 text-xs font-normal ${on ? 'text-white/70' : 'text-faint'}`}>{fin}/{rs.length}</span>
            </button>
          )
        })}
      </div>

      <div className="space-y-2">
        {list.map((m, i) => {
          const bye = isBye(m)
          const done = m.status === 'FINISHED'
          const live = m.status === 'IN_PROGRESS'
          const aWon = !!(m.winner_team_id && m.winner_team_id === m.team_a_id)
          const bWon = !!(m.winner_team_id && m.winner_team_id === m.team_b_id)
          const a = split(m.team_a_name)
          const b = split(m.team_b_name)
          const row = (t: { names: string; clubs: string }, won: boolean, lost: boolean, side: 'A' | 'B') => (
            t.names ? (
              <div className="min-w-0">
                <div className={`text-[15px] leading-snug break-keep ${won ? 'font-bold text-accent' : lost ? 'text-faint' : 'font-semibold text-body'}`}>
                  {won && <span className="mr-1">✓</span>}{t.names}
                </div>
                {t.clubs && <div className="text-xs text-faint break-keep">{t.clubs}</div>}
              </div>
            ) : (
              <div className="text-[15px] text-faint">{pending(m, i, side)}</div>
            )
          )
          return (
            <div key={m.match_id || i}
              className={`rounded-xl border p-3 ${live ? 'border-live/40 bg-white' : bye ? 'border-line bg-soft' : 'border-line bg-white'}`}>
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <span className="text-xs text-faint">{i + 1}경기{!bye && <> · {m.court || '코트 미정'}</>}</span>
                {bye ? <span className="text-xs px-2.5 py-0.5 rounded-full bg-soft2 text-sub">부전승</span>
                  : live ? <span className="text-xs px-2.5 py-0.5 rounded-full bg-liveSoft text-live font-bold">경기 중</span>
                  : done ? <span className="text-xs px-2.5 py-0.5 rounded-full bg-soft2 text-accent font-bold">종료{m.score ? ` ${m.score}` : ''}</span>
                  : <span className="text-xs px-2.5 py-0.5 rounded-full bg-soft2 text-faint">대기</span>}
              </div>
              {bye ? (
                row(a.names ? a : b, false, false, 'A')
              ) : (
                <div className="space-y-1.5">
                  {row(a, aWon, bWon && done, 'A')}
                  <div className="border-t border-line" />
                  {row(b, bWon, aWon && done, 'B')}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
