// src/components/ClubOpsDialog.tsx
// 단체전 클럽 불참 처리 · 조 이동 확인 창 (대시보드 클럽 관리, 메인 관리자)
// 먼저 "이렇게 바뀝니다"를 보여주고(미리 보기 — 아무것도 안 바뀜) 확인을 받은 뒤 한 번에 처리한다.
// 실제 처리는 DB 함수(049): rpc_club_withdraw / rpc_club_move_group
'use client'
import { useState, useEffect, useCallback } from 'react'
import { supabase } from '@/lib/supabase'

type Brief = { round: string | null; court: number | null; court_order: number | null; status: string | null; lineup: boolean; opponent: string }
type MovePreview = { club: string; from_group: string | null; to_group: string | null; from_left: number; to_size: number; removed: Brief[]; created: { opponent: string }[] }
type WithdrawPreview = {
  club: string; played: boolean; placed: boolean; is_league: boolean; group_label: string | null; group_size: number; group_size_after: number
  remove_from_group: boolean; delete: Brief[]; walkover: Brief[]; later: Brief[]
  move_candidates: { club_id: string; club_name: string; group_label: string; group_size: number }[]
  move: MovePreview | null
}

export interface ClubOpsDialogProps {
  mode: 'withdraw' | 'move'
  club: { id: string; name: string; group_id: string | null }
  groups: { id: string; label: string }[]
  onClose: () => void
  onDone: (message: string) => void
}

const ROUND: Record<string, string> = { group: '예선', full_league: '풀리그', round_of_32: '32강', round_of_16: '16강', quarter: '8강', semi: '4강', final: '결승' }
const where = (b: Brief) => [ROUND[b.round || ''] || b.round, b.court != null ? `코트 ${b.court}${b.court_order != null ? ' ' + b.court_order + '번째' : ''}` : '코트 미정'].filter(Boolean).join(' · ')
const friendly = (m: string) => /could not find the function|schema cache/i.test(m)
  ? 'DB에 클럽 불참·조 이동 기능이 아직 적용되지 않았습니다. (049)' : m

function Line({ children }: { children: React.ReactNode }) {
  return <div className="px-3 py-2.5 border-t border-line first:border-t-0 text-sm text-body">{children}</div>
}
function TieList({ items, vs = true }: { items: Brief[]; vs?: boolean }) {
  return (
    <ul className="mt-1 space-y-0.5">
      {items.map((b, i) => (
        <li key={i} className="text-xs text-sub break-words">· {where(b)}{vs ? ` · 상대 ${b.opponent}` : ''}
          {b.lineup && <span className="text-wait font-semibold"> · 오더 제출됨</span>}</li>
      ))}
    </ul>
  )
}
function MoveLines({ mv }: { mv: MovePreview }) {
  return (
    <>
      <Line>
        <b>{mv.club}</b> 이동: {mv.from_group ? `${mv.from_group} → ` : ''}{mv.to_group}
        <div className="text-xs text-sub mt-0.5">{mv.from_group ? `${mv.from_group} ${mv.from_left}클럽 · ` : ''}{mv.to_group} {mv.to_size}클럽</div>
      </Line>
      {mv.removed.length > 0 && (
        <Line>{mv.from_group}의 대전 {mv.removed.length}개가 없어집니다<TieList items={mv.removed} /></Line>
      )}
      {mv.created.length > 0 && (
        <Line>
          {mv.to_group}에 새 대전 {mv.created.length}개가 생깁니다 — <span className="text-wait font-semibold">코트 배정이 필요합니다</span>
          <ul className="mt-1 space-y-0.5">{mv.created.map((c, i) => <li key={i} className="text-xs text-sub break-words">· 상대 {c.opponent}</li>)}</ul>
        </Line>
      )}
    </>
  )
}

export default function ClubOpsDialog({ mode, club, groups, onClose, onDone }: ClubOpsDialogProps) {
  const [wd, setWd] = useState<WithdrawPreview | null>(null)
  const [mv, setMv] = useState<MovePreview | null>(null)
  const [choice, setChoice] = useState<'keep' | 'move'>('keep')
  const [moveClubId, setMoveClubId] = useState('')
  const [toGroupId, setToGroupId] = useState('')
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const call = useCallback(async (apply: boolean) => {
    const res = mode === 'withdraw'
      ? await supabase.rpc('rpc_club_withdraw', { p_club_id: club.id, p_apply: apply, p_move_club_id: choice === 'move' && moveClubId ? moveClubId : null })
      : await supabase.rpc('rpc_club_move_group', { p_club_id: club.id, p_to_group_id: toGroupId, p_apply: apply })
    if (res.error) throw new Error(friendly(res.error.message))
    return res.data as any
  }, [mode, club.id, choice, moveClubId, toGroupId])

  // 미리 보기 — 선택이 바뀔 때마다 다시 (DB 는 바뀌지 않음)
  useEffect(() => {
    if (mode === 'move' && !toGroupId) { setMv(null); return }
    let dead = false
    setLoading(true); setError('')
    call(false).then(d => { if (dead) return; if (mode === 'withdraw') setWd(d); else setMv(d) })
      .catch(e => { if (dead) return; setError(e.message); if (mode === 'move') setMv(null); else setWd(w => w ? { ...w, move: null } : w) })
      .finally(() => { if (!dead) setLoading(false) })
    return () => { dead = true }
  }, [call, mode, toGroupId])

  async function apply() {
    setSaving(true); setError('')
    try {
      const d = await call(true)
      if (mode === 'withdraw') {
        const parts = [`${d.club} 불참 처리`]
        if (d.delete?.length) parts.push(`대전 ${d.delete.length}개 삭제`)
        if (d.walkover?.length) parts.push(`w.o ${d.walkover.length}대전`)
        if (d.move) parts.push(`${d.move.club} → ${d.move.to_group}`)
        if (d.later?.length) parts.push(`상대 미정 ${d.later.length}대전은 나중에 부전승 처리`)
        onDone('✅ ' + parts.join(' · '))
      } else onDone(`✅ ${d.club} → ${d.to_group} 이동 · 새 대전 ${d.created?.length || 0}개는 코트 배정 필요`)
    } catch (e: any) { setError(e.message) } finally { setSaving(false) }
  }

  const shrink = !!wd && wd.remove_from_group && !wd.is_league && wd.group_size_after < wd.group_size
  const canApply = !loading && !saving && !error && (mode === 'withdraw' ? !!wd && (choice === 'keep' || !!moveClubId) : !!mv)
  const otherGroups = groups.filter(g => g.id !== club.group_id)

  return (
    <div className="fixed inset-0 z-50 bg-black/45 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={onClose}>
      <div className="bg-white w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl max-h-[90vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
        <div className="px-5 pt-5 pb-3">
          <h2 className="text-base font-bold text-body">{mode === 'withdraw' ? '불참 처리' : '조 이동'}</h2>
          <p className="text-sm text-sub mt-0.5 break-words">{club.name}{wd?.group_label ? ` · ${wd.group_label}` : ''}</p>
        </div>

        <div className="px-5 pb-5 space-y-4">
          {mode === 'move' && (
            <div>
              <label className="text-xs font-semibold text-sub">옮길 조</label>
              <select value={toGroupId} onChange={e => setToGroupId(e.target.value)}
                className="mt-1 w-full border border-line rounded-lg px-3 py-2.5 text-sm bg-white">
                <option value="">조를 고르세요</option>
                {otherGroups.map(g => <option key={g.id} value={g.id}>{g.label}</option>)}
              </select>
            </div>
          )}

          {(wd || mv) && (
            <div>
              <div className="text-xs font-semibold text-sub mb-1.5">이렇게 바뀝니다</div>
              <div className="border border-line rounded-xl overflow-hidden">
                {mode === 'withdraw' && wd && (
                  <>
                    {wd.remove_from_group
                      ? <Line>{wd.group_label}에서 빠집니다 ({wd.group_size}클럽 → {wd.group_size_after}클럽)</Line>
                      : wd.placed
                        ? <Line>이미 대전을 한 클럽이라 {wd.group_label}에는 그대로 남고, 끝난 대전 결과도 그대로입니다</Line>
                        : <Line>조에 들어 있지 않은 클럽입니다</Line>}
                    {wd.delete.length > 0 && <Line>아직 안 한 대전 {wd.delete.length}개가 없어집니다<TieList items={wd.delete} /></Line>}
                    {wd.walkover.length > 0 && <Line>남은 대전 {wd.walkover.length}개가 상대 승(w.o)으로 끝납니다<TieList items={wd.walkover} /></Line>}
                    {wd.later.length > 0 && (
                      <Line><span className="text-wait font-semibold">상대가 아직 안 정해진 대전 {wd.later.length}개는 그대로 둡니다</span>
                        <div className="text-xs text-sub mt-0.5">상대가 정해지면 관리자 도구의 부전승 처리를 눌러 주세요.</div>
                        <TieList items={wd.later} vs={false} /></Line>
                    )}
                    {!wd.delete.length && !wd.walkover.length && !wd.later.length && <Line>남은 대전이 없어 대전은 바뀌지 않습니다</Line>}
                    <Line>클럽과 선수 명단은 지워지지 않고 &quot;불참&quot;으로 남습니다</Line>
                    {choice === 'move' && wd.move && <MoveLines mv={wd.move} />}
                  </>
                )}
                {mode === 'move' && mv && <MoveLines mv={mv} />}
              </div>
            </div>
          )}

          {mode === 'withdraw' && wd && shrink && (
            <div>
              <div className="text-xs font-semibold text-sub mb-1">{wd.group_label}: {wd.group_size_after}클럽이 됩니다</div>
              <label className="flex items-start gap-2 py-1.5 text-sm text-body">
                <input type="radio" className="mt-1" checked={choice === 'keep'} onChange={() => { setChoice('keep'); setMoveClubId('') }} />
                <span>그대로 둔다 ({wd.group_size_after}클럽 조)</span>
              </label>
              <label className={`flex items-start gap-2 py-1.5 text-sm ${wd.move_candidates.length ? 'text-body' : 'text-faint'}`}>
                <input type="radio" className="mt-1" disabled={!wd.move_candidates.length} checked={choice === 'move'} onChange={() => setChoice('move')} />
                <span className="flex-1">다른 조에서 한 클럽 옮겨 온다
                  {!wd.move_candidates.length && <span className="block text-xs">옮겨 올 수 있는 클럽이 없습니다 (3클럽 이상이고 시작 전인 조만)</span>}
                  {choice === 'move' && (
                    <select value={moveClubId} onChange={e => setMoveClubId(e.target.value)}
                      className="mt-1.5 w-full border border-line rounded-lg px-3 py-2.5 text-sm bg-white">
                      <option value="">클럽을 고르세요</option>
                      {wd.move_candidates.map(c => <option key={c.club_id} value={c.club_id}>{c.group_label}({c.group_size}클럽) {c.club_name}</option>)}
                    </select>
                  )}
                </span>
              </label>
            </div>
          )}

          {loading && !wd && !mv && <div className="text-sm text-sub py-4 text-center">확인하는 중…</div>}
          {error && <div className="rounded-lg bg-liveSoft text-live text-sm px-3 py-2.5">{error}</div>}

          <div className="flex gap-2 justify-end pt-1">
            <button onClick={onClose} className="px-4 py-2.5 rounded-lg border border-line text-sm font-semibold text-sub">취소</button>
            <button onClick={apply} disabled={!canApply}
              className={`px-4 py-2.5 rounded-lg text-sm font-bold text-white disabled:opacity-40 ${mode === 'withdraw' ? 'bg-live' : 'bg-accent'}`}>
              {saving ? '처리 중…' : mode === 'withdraw' ? '불참 처리' : '조 이동'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
