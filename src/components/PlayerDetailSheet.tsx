'use client'
// ============================================================
// src/components/PlayerDetailSheet.tsx
// 대회보기: 선수 이름을 누르면 앱A '회원 상세'와 같은 내용을 아래에서 올라오는 창으로 보여준다.
// - PlayerDetailProvider 로 감싼 화면에서만 이름이 눌린다 (운영자 대진표 등은 그대로).
// - 데이터는 /api/player-detail (앱A 공개 정보만) 에서 가져온다.
// ============================================================
import React, { createContext, useContext, useEffect, useState, useCallback } from 'react'
import { useNameSearch, hitSearch, HIT_CLASS } from '@/lib/name-search'

type Target = { name: string; club: string; memberId?: string }
const Ctx = createContext<((t: Target) => void) | null>(null)

function formatGrade(v: unknown): string {
  if (v === null || v === undefined) return ''
  const s = String(v).replace(/\s+/g, '').replace(/점$/, '').replace(/(\d+)\.0$/, '$1')
  return s ? `${s}점` : ''
}

// 선수 이름: Provider 안이면 누를 수 있는 버튼, 밖이면 그냥 글자
export function PlayerName({ name, club, className, children }: {
  name: string; club?: string; className?: string; children?: React.ReactNode
}) {
  const open = useContext(Ctx)
  // 대회보기 이름 검색: 이름이나 클럽이 검색어와 맞으면 노란 바탕으로 강조
  const q = useNameSearch()
  if (q && (hitSearch(name, q) || hitSearch(club, q))) className = `${className || ''} ${HIT_CLASS}`
  if (!open || !name || name === 'TBD' || name === 'BYE') return <span className={className}>{children ?? name}</span>
  return (
    <button
      type="button"
      onClick={e => { e.stopPropagation(); e.preventDefault(); open({ name, club: club || '' }) }}
      className={`${className || ''} text-left underline decoration-dotted decoration-line underline-offset-2 hover:decoration-current cursor-pointer max-w-full`}
      title={`${name} 선수 기록 보기`}
    >
      {children ?? name}
    </button>
  )
}

export function PlayerDetailProvider({ children }: { children: React.ReactNode }) {
  const [target, setTarget] = useState<Target | null>(null)
  const open = useCallback((t: Target) => setTarget(t), [])
  return (
    <Ctx.Provider value={open}>
      {children}
      {target && <PlayerDetailSheet target={target} onClose={() => setTarget(null)} onPick={setTarget} />}
    </Ctx.Provider>
  )
}

function PlayerDetailSheet({ target, onClose, onPick }: {
  target: Target; onClose: () => void; onPick: (t: Target) => void
}) {
  const nowYear = new Date().getFullYear()
  // 0 = 현재 (앱A 현재 랭킹: 대회별 최근 회차 포인트만 합산 + 전체 이력), 연도 = 그 시즌 기록
  const [year, setYear] = useState(0)
  const [data, setData] = useState<any>(null)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [tab, setTab] = useState<'jta' | 'external'>('jta')

  useEffect(() => {
    let alive = true
    setLoading(true); setFailed(false); setTab('jta')
    const q = new URLSearchParams({ year: String(year) })
    if (target.memberId) q.set('member_id', target.memberId)
    else { q.set('name', target.name); if (target.club) q.set('club', target.club) }
    fetch(`/api/player-detail?${q}`)
      .then(r => r.json())
      .then(j => { if (alive) { setData(j); setFailed(!j?.ok) } })
      .catch(() => { if (alive) setFailed(true) })
      .finally(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [target, year])

  // ESC 로 닫기 + 뒤 화면 스크롤 잠금
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { window.removeEventListener('keydown', onKey); document.body.style.overflow = prev }
  }, [onClose])

  const seasonOptions = Array.from({ length: 5 }, (_, i) => nowYear + 1 - i)
  const member = data?.found ? data.member : null
  const history: any[] = data?.history || []
  const external: any[] = data?.external || []
  const pendingExt = external.filter(h => !h.admin_applied).length

  return (
    <div className="fixed inset-0 z-[100] flex items-end sm:items-center justify-center" role="dialog" aria-modal="true" aria-label="선수 상세">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div className="relative w-full sm:max-w-md bg-white rounded-t-2xl sm:rounded-2xl shadow-xl max-h-[85vh] flex flex-col">
        <div className="flex items-center justify-between px-5 pt-4 pb-3 border-b border-line">
          <h2 className="text-base font-bold text-body">선수 상세</h2>
          <button onClick={onClose} className="w-8 h-8 -mr-2 flex items-center justify-center rounded-full text-faint hover:bg-soft2" aria-label="닫기">✕</button>
        </div>

        <div className="overflow-y-auto px-5 py-4">
          {loading ? (
            <div className="space-y-3 animate-pulse">
              <div className="h-6 w-1/3 bg-soft2 rounded" />
              <div className="h-4 w-2/3 bg-soft2 rounded" />
              <div className="h-16 w-full bg-soft2 rounded" />
              {[1, 2, 3].map(i => <div key={i} className="h-10 w-full bg-soft2 rounded" />)}
            </div>
          ) : failed ? (
            <p className="text-sm text-sub text-center py-8">선수 정보를 불러오지 못했어요. 잠시 후 다시 시도해 주세요.</p>
          ) : !member ? (
            data?.candidates?.length > 0 ? (
              <div>
                <p className="text-sm text-sub mb-3">
                  <b>{target.name}</b> 선수가 여러 명이에요. 찾는 선수를 골라 주세요.
                </p>
                <div className="space-y-2">
                  {data.candidates.map((c: any) => (
                    <button key={c.member_id} onClick={() => onPick({ name: target.name, club: target.club, memberId: c.member_id })}
                      className="w-full text-left px-3 py-2.5 bg-soft hover:bg-soft2 rounded-lg">
                      <span className="text-sm font-bold text-body">{c.name}</span>
                      <span className="text-xs text-sub ml-2">{c.club || '소속 없음'}{c.grade ? ` · ${formatGrade(c.grade)}` : ''}{c.division ? ` · ${c.division}` : ''}</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <p className="text-sm text-sub text-center py-8">
                <b>{target.name}</b>{target.club ? `(${target.club})` : ''} 선수의 협회 회원 기록을 찾을 수 없어요.
              </p>
            )
          ) : (
            <div>
              {/* 프로필 */}
              <div className="space-y-2 mb-5">
                <div className="flex items-center gap-2">
                  <span className="text-lg font-bold text-body">{member.name}</span>
                  {member.grade && (
                    <span className="px-2 py-0.5 bg-ink/10 text-ink text-xs font-semibold rounded-full">등급 {formatGrade(member.grade)}</span>
                  )}
                </div>
                <div className="text-sm text-sub space-y-0.5">
                  {member.club && <p>소속: {member.club}</p>}
                  {member.division && <p>랭킹부서: {member.division}</p>}
                  {member.status && <p>상태: {member.status}</p>}
                </div>
                {data.club_mismatch && (
                  <p className="text-[11px] text-wait bg-waitSoft rounded px-2 py-1">
                    대회 신청 소속({target.club})과 협회 등록 소속이 달라 이름으로 찾았어요.
                  </p>
                )}
                <div className="mt-3 flex gap-3">
                  <div className="flex-1 bg-soft rounded-lg px-4 py-3">
                    <span className="text-xs text-sub">{data.season_year ? `${data.season_year}시즌 총 포인트` : '현재 포인트'}</span>
                    <p className="text-2xl font-bold text-ink">{Number(data.total_points || 0).toLocaleString()}</p>
                  </div>
                  <div className="bg-soft rounded-lg px-4 py-3 text-center min-w-[90px]">
                    <span className="text-xs text-sub">{data.season_year ? '시즌 순위' : '현재 랭킹'}</span>
                    {data.rank ? (
                      <p className="text-2xl font-bold text-body">{data.rank}<span className="text-sm font-medium text-sub">위</span></p>
                    ) : (
                      <p className="text-lg font-bold text-faint">-</p>
                    )}
                  </div>
                </div>
              </div>

              {/* 시즌 */}
              <div className="flex items-center gap-2 mb-3">
                <span className="text-sm font-medium text-body">시즌:</span>
                <select value={year} onChange={e => setYear(Number(e.target.value))}
                  className="text-sm border border-line rounded-lg px-3 py-1.5 bg-white">
                  <option value={0}>현재 (전체 이력)</option>
                  {seasonOptions.map(y => <option key={y} value={y}>{y}년</option>)}
                </select>
              </div>

              {/* 탭 */}
              <div className="flex border-b border-line mb-3">
                {(['jta', 'external'] as const).map(k => (
                  <button key={k} onClick={() => setTab(k)}
                    className={`flex-1 py-2 text-sm font-medium relative ${tab === k ? 'text-ink' : 'text-sub'}`}>
                    {k === 'jta' ? 'JTA 대회' : '외부대회'}
                    {k === 'external' && pendingExt > 0 && (
                      <span className="ml-1 inline-flex items-center justify-center w-4 h-4 text-[11px] font-bold bg-wait text-white rounded-full">{pendingExt}</span>
                    )}
                    {tab === k && <span className="absolute bottom-0 left-[15%] right-[15%] h-0.5 bg-ink rounded-full" />}
                  </button>
                ))}
              </div>

              {tab === 'jta' ? (
                history.length === 0 ? (
                  <p className="text-sm text-sub py-4 text-center">{year ? '해당 시즌 대회 기록이 없습니다.' : '대회 기록이 없습니다.'}</p>
                ) : (
                  <div className="space-y-2">
                    {history.map((h, i) => {
                      // 현재 보기에서, 다음 회차로 대체돼 현재 포인트에 안 들어가는 대회
                      const dropped = year === 0 && h.counted === false
                      return (
                      <div key={i} className={`flex items-start justify-between py-2.5 px-3 bg-soft rounded-lg ${dropped ? 'opacity-50' : ''}`}>
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-body">{h.tournament_name}</p>
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-0.5">
                            <p className="text-xs text-sub">{h.date} · {h.division}</p>
                            {h.grade && <span className="text-[11px] px-1.5 py-0.5 bg-soft2 text-sub rounded">출전등급 {formatGrade(h.grade)}</span>}
                          </div>
                        </div>
                        <div className="text-right ml-2 shrink-0">
                          <p className="text-sm font-semibold text-body">{h.rank}</p>
                          <p className={`text-xs font-medium ${dropped ? 'text-faint line-through' : 'text-ink'}`}>+{h.points}</p>
                          {dropped && <p className="text-[11px] text-faint">다음 회차로 대체</p>}
                        </div>
                      </div>
                      )
                    })}
                  </div>
                )
              ) : external.length === 0 ? (
                <p className="text-sm text-sub py-4 text-center">외부대회 신고 내역이 없습니다.</p>
              ) : (
                <div className="space-y-2">
                  {external.map(h => (
                    <div key={h.id} className="py-2.5 px-3 bg-soft rounded-lg flex items-start justify-between">
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-1.5 mb-0.5">
                          <span className={`text-[11px] font-medium px-1.5 py-0.5 rounded ${h.tournament_type === '전국대회' ? 'bg-liveSoft text-live' : 'bg-soft2 text-ink'}`}>{h.tournament_type}</span>
                          <span className="text-[11px] text-sub">{h.tournament_date}</span>
                        </div>
                        <p className="text-sm font-medium text-body">{h.tournament_name}</p>
                        {h.tournament_division && <p className="text-xs text-sub mt-0.5">{h.tournament_division}</p>}
                        {h.admin_applied && h.expected_grade && Number(h.expected_grade) !== Number(h.before_grade) && (
                          <span className="inline-block mt-1 text-[11px] font-semibold text-accent bg-soft2 border border-accent/30 rounded px-1.5 py-0.5">
                            {formatGrade(h.before_grade)} → {formatGrade(h.expected_grade)}
                          </span>
                        )}
                        <p className={`text-[11px] mt-1 ${h.admin_applied ? 'text-accent' : 'text-wait'}`}>
                          {h.admin_applied ? '✅ 등급 반영 완료' : '🟡 관리자 검토중'}
                        </p>
                      </div>
                      <span className={`ml-2 shrink-0 text-xs font-semibold px-2 py-0.5 rounded-full ${h.result === '우승' ? 'bg-waitSoft text-wait' : h.result === '준우승' ? 'bg-soft2 text-sub' : 'bg-soft2 text-sub'}`}>{h.result}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
