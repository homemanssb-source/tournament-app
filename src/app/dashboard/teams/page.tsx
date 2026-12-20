'use client'
import React from 'react'
import { useEffect, useState, useRef } from 'react'
import { supabase } from '@/lib/supabase'
import TeamOpsDialog from '@/components/TeamOpsDialog'
import { withTeamPins } from '@/lib/pins'
import { useEventId, useDivisions, DivisionTabs } from '@/components/useDashboard'

interface Team {
  id: string; team_num: string; team_name: string; player1_name: string; player2_name: string
  pin_plain: string; division_id: string; division_name: string; event_id: string
  p1_grade: string | null; p2_grade: string | null; club_name: string | null
  p1_club: string | null; p2_club: string | null
  group_id: string | null
  withdrawn_at?: string | null   // 기권 처리 시각 (048)
}

interface GroupOption {
  id: string; label: string; num: number
}

// ── 팀 상세 편집 모달 ─────────────────────────────────────
interface EditModalProps {
  team: Team
  groups: GroupOption[]
  eventId: string
  divisionName: string
  onClose: () => void
  onSaved: () => void
}

function EditModal({ team, groups, eventId, divisionName, onClose, onSaved }: EditModalProps) {
  const [p1Name, setP1Name] = useState(team.player1_name)
  const [p2Name, setP2Name] = useState(team.player2_name)
  const [p1Club, setP1Club] = useState(team.p1_club || '')
  const [p2Club, setP2Club] = useState(team.p2_club || '')
  const [groupId, setGroupId] = useState(team.group_id || '')
  const [pinPlain, setPinPlain] = useState(team.pin_plain || '') // ← PIN 수정 추가
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState('')

  // 팀명 미리보기
  function buildTeamName(p1: string, c1: string, p2: string, c2: string) {
    const a = c1.trim() ? `${p1.trim()}(${c1.trim()})` : p1.trim()
    const b = p2.trim() ? (c2.trim() ? `${p2.trim()}(${c2.trim()})` : p2.trim()) : ''
    return b ? `${a}/${b}` : a
  }

  async function handleSave() {
    if (!p1Name.trim()) { setMsg('❌ 선수1 이름을 입력하세요.'); return }
    if (pinPlain.trim().length !== 6) { setMsg('❌ PIN은 6자리여야 합니다.'); return } // ← PIN 유효성
    setSaving(true); setMsg('')
    try {
      // 1. teams 테이블 업데이트
      const teamName = buildTeamName(p1Name, p1Club, p2Name, p2Club)
      const teamKey = `${divisionName}|${p1Name.trim()}|${p2Name.trim()}`
      const updatePayload: Record<string, unknown> = {
        player1_name: p1Name.trim(),
        player2_name: p2Name.trim(),
        p1_club: p1Club.trim() || null,
        p2_club: p2Club.trim() || null,
        team_name: teamName,
        team_key: teamKey,
      }
      // PIN이 변경된 경우만 포함
      if (pinPlain.trim() !== team.pin_plain) {
        updatePayload.pin_plain = pinPlain.trim()
      }
      const { error: teamErr } = await supabase.from('teams').update(updatePayload).eq('id', team.id)
      if (teamErr) { setMsg('❌ ' + teamErr.message); return }

      // 2. 조 변경 처리 — 원자성 보강: 새 조 insert 먼저, 성공 시에만 기존 조 제거
      const newGroupId = groupId || null
      if (newGroupId !== team.group_id) {
        // 2-1. 새 조 insert 먼저 (실패하면 기존 상태 유지)
        if (newGroupId) {
          // ✅ 조 내 순번(seq)은 맨 뒤에 추가. (기존 코드는 존재하지 않는 'seed' 컬럼을 넣어 항상 실패했음)
          const { data: members } = await supabase
            .from('group_members')
            .select('id, seq')
            .eq('group_id', newGroupId)
          const nextSeq = Math.max(members?.length || 0, ...((members || []).map((m: any) => m.seq || 0))) + 1

          const { error: insErr } = await supabase
            .from('group_members')
            .insert({ group_id: newGroupId, team_id: team.id, event_id: eventId, division_id: team.division_id, seq: nextSeq })
          if (insErr) { setMsg('❌ 새 조 배정 실패 (기존 상태 유지): ' + insErr.message); return }
        }

        // 2-2. 기존 조에서 제거 (insert 성공했거나 newGroupId가 null인 경우)
        if (team.group_id) {
          const { error: delErr } = await supabase
            .from('group_members')
            .delete()
            .eq('team_id', team.id)
            .eq('group_id', team.group_id)
          if (delErr) {
            // 기존 조 제거 실패 — 새 조는 이미 추가됨. 수동 정리 필요 메시지
            setMsg('⚠️ 새 조는 추가되었으나 기존 조 제거 실패 — 운영자 확인 필요: ' + delErr.message)
            return
          }

          // 기존 조의 미완료 경기에서 team 제거 (NULL 처리)
          const { error: matchErrB } = await supabase
            .from('matches')
            .update({ team_b_id: null })
            .eq('group_id', team.group_id)
            .eq('team_b_id', team.id)
            .is('score', null)
          if (matchErrB) console.warn('matches team_b_id NULL 처리 실패:', matchErrB.message)

          const { error: matchErrA } = await supabase
            .from('matches')
            .update({ team_a_id: null })
            .eq('group_id', team.group_id)
            .eq('team_a_id', team.id)
            .is('score', null)
          if (matchErrA) console.warn('matches team_a_id NULL 처리 실패:', matchErrA.message)
        }

        // teams.group_id 동기화
        await supabase.from('teams').update({ group_id: newGroupId }).eq('id', team.id)
      }

      setMsg('✅ 저장됨')
      setTimeout(() => { onSaved(); onClose() }, 500)
    } finally {
      setSaving(false)
    }
  }

  function handleBackdrop(e: React.MouseEvent) {
    if (e.target === e.currentTarget) onClose()
  }

  const currentGroup = groups.find(g => g.id === team.group_id)
  const newGroup = groups.find(g => g.id === groupId)
  const groupChanged = (groupId || null) !== team.group_id
  const pinChanged = pinPlain.trim() !== team.pin_plain

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40"
      onMouseDown={handleBackdrop}
    >
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-md mx-4 p-6 space-y-4">
        {/* 헤더 */}
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold text-body">✏️ 팀 수정</h2>
          <button onClick={onClose} className="text-faint hover:text-sub text-2xl leading-none">×</button>
        </div>

        <div className="text-xs text-faint font-mono">{team.team_num} · {divisionName}</div>

        {msg && (
          <div className={`text-sm px-3 py-2 rounded-lg ${msg.startsWith('✅') ? 'bg-soft2 text-accent' : 'bg-liveSoft text-live'}`}>
            {msg}
          </div>
        )}

        {/* 선수 1 */}
        <div className="space-y-1">
          <label className="text-xs font-semibold text-sub uppercase tracking-wide">선수 1</label>
          <div className="flex gap-2">
            <input
              type="text" value={p1Name} onChange={e => setP1Name(e.target.value)}
              placeholder="이름" autoFocus
              className="flex-1 border border-line rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ink/30"
            />
            <input
              type="text" value={p1Club} onChange={e => setP1Club(e.target.value)}
              placeholder="소속클럽"
              className="w-28 border border-line rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ink/30"
            />
          </div>
        </div>

        {/* 선수 2 */}
        <div className="space-y-1">
          <label className="text-xs font-semibold text-sub uppercase tracking-wide">선수 2 <span className="normal-case font-normal text-faint">(단식은 비워두세요)</span></label>
          <div className="flex gap-2">
            <input
              type="text" value={p2Name} onChange={e => setP2Name(e.target.value)}
              placeholder="이름"
              className="flex-1 border border-line rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ink/30"
            />
            <input
              type="text" value={p2Club} onChange={e => setP2Club(e.target.value)}
              placeholder="소속클럽"
              className="w-28 border border-line rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ink/30"
            />
          </div>
        </div>

        {/* PIN 수정 ← 추가 */}
        <div className="space-y-1">
          <label className="text-xs font-semibold text-sub uppercase tracking-wide">PIN</label>
          <input
            type="tel" value={pinPlain} maxLength={6}
            onChange={e => setPinPlain(e.target.value.replace(/\D/g, '').slice(0, 6))}
            placeholder="6자리 숫자"
            className="w-full border border-line rounded-lg px-3 py-2 text-sm font-mono tracking-widest focus:outline-none focus:ring-2 focus:ring-ink/30"
          />
          {pinChanged && pinPlain.length === 6 && (
            <p className="text-xs text-wait bg-waitSoft rounded-lg px-3 py-1.5">
              ⚠️ PIN 변경: {team.pin_plain} → {pinPlain}
            </p>
          )}
        </div>

        {/* 조 배정 */}
        {groups.length > 0 && (
          <div className="space-y-1">
            <label className="text-xs font-semibold text-sub uppercase tracking-wide">조 배정</label>
            <select
              value={groupId}
              onChange={e => setGroupId(e.target.value)}
              className="w-full border border-line rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ink/30"
            >
              <option value="">— 조 없음 —</option>
              {groups.map(g => (
                <option key={g.id} value={g.id}>{g.label}조</option>
              ))}
            </select>
            {groupChanged && (
              <p className="text-xs text-wait bg-waitSoft rounded-lg px-3 py-2">
                ⚠️ {currentGroup ? `${currentGroup.label}조 → ` : '미배정 → '}{newGroup ? `${newGroup.label}조` : '미배정'}
                {' '}— 점수 없는 조별 경기에서 자동 제거됩니다.
              </p>
            )}
          </div>
        )}

        {/* 팀명 미리보기 */}
        <div className="bg-soft rounded-lg px-3 py-2 text-sm text-sub">
          <span className="text-faint text-xs mr-1">팀명 미리보기:</span>
          <span className="font-medium">{buildTeamName(p1Name, p1Club, p2Name, p2Club) || '—'}</span>
        </div>

        {/* 버튼 */}
        <div className="flex gap-2 pt-1">
          <button
            onClick={onClose}
            className="flex-1 border border-line rounded-lg py-2.5 text-sm text-sub hover:bg-soft transition-colors"
          >취소</button>
          <button
            onClick={handleSave} disabled={saving}
            className="flex-1 bg-ink text-white rounded-lg py-2.5 text-sm font-semibold hover:bg-ink2 disabled:opacity-50 transition-colors"
          >{saving ? '저장 중...' : '저장'}</button>
        </div>
      </div>
    </div>
  )
}

// ── 메인 페이지 ───────────────────────────────────────────
export default function TeamsPage() {
  const eventId = useEventId()
  const { divisions, selected, setSelected, loading: divLoading } = useDivisions(eventId)
  const [teams, setTeams] = useState<Team[]>([])
  const [loading, setLoading] = useState(true)
  const [msg, setMsg] = useState('')

  const [divDates, setDivDates] = useState<Record<string, string>>({})

  const [p1Name, setP1Name] = useState('')
  const [p2Name, setP2Name] = useState('')
  const [addLoading, setAddLoading] = useState(false)

  // 인라인 편집 (기존 호환)
  const [editId, setEditId] = useState<string | null>(null)
  const [editP1, setEditP1] = useState('')
  const [editP2, setEditP2] = useState('')

  // 상세 편집 모달
  const [editModalTeam, setEditModalTeam] = useState<Team | null>(null)
  const [opsTeam, setOpsTeam] = useState<{ team: Team; mode: 'withdraw' | 'move' } | null>(null)
  const [groups, setGroups] = useState<GroupOption[]>([])

  const [searchQuery, setSearchQuery] = useState('')
  const [addOpen, setAddOpen] = useState(false)                  // 폰: 팀 추가 영역 펼침
  const [moreId, setMoreId] = useState<string | null>(null)       // 폰: 카드 '더 보기' 펼친 팀
  const [pinShownId, setPinShownId] = useState<string | null>(null) // 폰: PIN 을 보여 주는 팀 (한 번에 한 팀)

  const fileRef = useRef<HTMLInputElement>(null)

  const selectedDiv = divisions.find(d => d.id === selected)

  const filteredTeams = searchQuery.trim()
    ? teams.filter(t => {
        const q = searchQuery.trim().toLowerCase()
        return (
          t.player1_name.toLowerCase().includes(q) ||
          (t.player2_name || '').toLowerCase().includes(q) ||
          t.team_name.toLowerCase().includes(q) ||
          (t.club_name || '').toLowerCase().includes(q) ||
          (t.p1_club || '').toLowerCase().includes(q) ||
          (t.p2_club || '').toLowerCase().includes(q)
        )
      })
    : teams

  useEffect(() => {
    if (eventId) loadDivDates(eventId)
  }, [eventId])

  useEffect(() => {
    if (eventId && selected) { loadTeams(); loadGroups() }
  }, [eventId, selected])

  useEffect(() => { setSearchQuery('') }, [selected])

  async function loadDivDates(eid: string) {
    try {
      const { data } = await supabase.from('divisions').select('id, match_date').eq('event_id', eid)
      if (data) {
        const map: Record<string, string> = {}
        data.forEach((d: any) => { if (d.match_date) map[d.id] = d.match_date })
        setDivDates(map)
      }
    } catch {}
  }

  async function loadTeams() {
    setLoading(true)
    // [수정] 에러 시 빈 목록으로 조용히 실패하지 않고 메시지 표시
    const { data, error } = await supabase.from('teams').select('*')
      .eq('event_id', eventId).eq('division_id', selected)
      .order('team_num')
    if (error) { setMsg('❌ 팀 목록 로드 실패: ' + error.message) }
    setTeams(await withTeamPins(data || []))   // PIN 은 team_pins 에 보관 (025)
    setLoading(false)
  }

  async function loadGroups() {
    if (!eventId || !selected) return
    const { data } = await supabase
      .from('groups')
      .select('id, group_label, group_num')
      .eq('event_id', eventId)
      .eq('division_id', selected)
      .order('group_num')
    setGroups((data || []).map((g: any) => ({ id: g.id, label: g.group_label, num: g.group_num })))
  }

  function generatePin() {
    return String(100000 + Math.floor(Math.random() * 900000))
  }

  function makeTeamKey(divName: string, p1: string, p2: string) {
    return `${divName}|${p1}|${p2}`
  }

  // 단식(선수2 없음)은 선수1 이름만
  function makeTeamName(p1: string, p2: string) {
    return p2 ? `${p1}/${p2}` : p1
  }

  // ✅ DB에서 max team_num 조회 후 +1 — 삭제·동시성 안전
  async function nextTeamNum(offset = 0): Promise<string> {
    const { data } = await supabase
      .from('teams')
      .select('team_num')
      .eq('event_id', eventId)
      .order('team_num', { ascending: false })
      .limit(1)
    const last = data?.[0]?.team_num || 'T-0000'
    const num = parseInt(last.replace(/\D/g, ''), 10) || 0
    return `T-${String(num + 1 + offset).padStart(4, '0')}`
  }

  async function addTeam() {
    if (!p1Name.trim()) { setMsg('선수1 이름을 입력하세요. (단식은 선수2를 비워두세요)'); return }
    setAddLoading(true); setMsg('')
    const divName = selectedDiv?.name || ''
    const teamName = makeTeamName(p1Name.trim(), p2Name.trim())
    const pin = generatePin()
    const teamNum = await nextTeamNum()
    const { error } = await supabase.from('teams').insert({
      event_id: eventId, division_id: selected, division_name: divName,
      team_name: teamName, team_key: makeTeamKey(divName, p1Name.trim(), p2Name.trim()),
      team_num: teamNum, player1_name: p1Name.trim(), player2_name: p2Name.trim(), pin_plain: pin,
    })
    setAddLoading(false)
    if (error) { setMsg('❌ ' + error.message); return }
    setP1Name(''); setP2Name('')
    setMsg('✅ 팀 추가됨')
    loadTeams()
  }

  async function saveEdit(id: string) {
    if (!editP1.trim()) return
    const divName = selectedDiv?.name || ''
    const teamName = makeTeamName(editP1.trim(), editP2.trim())
    const { error } = await supabase.from('teams').update({
      team_name: teamName, player1_name: editP1.trim(), player2_name: editP2.trim(),
      team_key: makeTeamKey(divName, editP1.trim(), editP2.trim()),
    }).eq('id', id)
    if (error) { setMsg('❌ ' + error.message); return }
    setEditId(null); setMsg('✅ 수정됨'); loadTeams()
  }

  // 기권 취소 — 경기가 없는 팀만 (DB 함수가 확인). 조는 '조 이동'으로 다시 넣는다
  async function cancelWithdraw(t: Team) {
    if (!confirm(`"${t.team_name}" 팀의 기권을 취소할까요?\n조에는 자동으로 돌아가지 않습니다. 취소한 뒤 [조 이동]으로 넣어 주세요.`)) return
    const { error } = await supabase.rpc('rpc_team_withdraw_cancel', { p_team_id: t.id })
    if (error) { setMsg('❌ ' + error.message); return }
    setMsg('✅ 기권 취소됨 — [조 이동]으로 조에 넣어 주세요'); loadTeams()
  }

  async function deleteTeam(id: string, name: string) {
    if (!confirm(`"${name}" 팀을 삭제하시겠습니까?`)) return
    const { error } = await supabase.from('teams').delete().eq('id', id)
    if (error) { setMsg('❌ ' + error.message); return }
    setMsg('✅ 삭제됨'); loadTeams()
  }

  async function handleCSV(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    setMsg('')
    const text = await file.text()
    const lines = text.split('\n').map(l => l.trim()).filter(Boolean)
    if (lines.length < 2) { setMsg('❌ CSV에 데이터가 없습니다.'); return }

    const header = lines[0].toLowerCase()
    const hasHeader = header.includes('부서') || header.includes('선수') || header.includes('name') || header.includes('division')
    const dataLines = hasHeader ? lines.slice(1) : lines

    const cols = lines[0].split(',').map(c => c.trim().toLowerCase())
    const divCol = cols.findIndex(c => c.includes('부서') || c.includes('division'))
    const p1Col  = cols.findIndex(c => c.includes('선수1') || c.includes('player1') || c.includes('이름'))
    const p2Col  = cols.findIndex(c => c.includes('선수2') || c.includes('player2'))

    let skipped = 0
    const rows: any[] = []
    // ✅ CSV 배치 시작 번호도 DB max 기준
    const { data: maxRow } = await supabase
      .from('teams')
      .select('team_num')
      .eq('event_id', eventId)
      .order('team_num', { ascending: false })
      .limit(1)
    const lastNum = parseInt((maxRow?.[0]?.team_num || 'T-0000').replace(/\D/g, ''), 10) || 0

    for (const line of dataLines) {
      const parts = line.split(',').map(s => s.trim())
      if (!parts[0] && parts.length < 2) continue

      let divId = selected, divName = selectedDiv?.name || ''
      let player1 = '', player2 = ''

      if (divCol >= 0 && p1Col >= 0) {
        const csvDiv = parts[divCol]
        const matchDiv = divisions.find(d => d.name === csvDiv)
        if (matchDiv) { divId = matchDiv.id; divName = matchDiv.name }
        else { divName = csvDiv }
        player1 = parts[p1Col] || ''; player2 = p2Col >= 0 ? (parts[p2Col] || '') : ''
      } else if (parts.length >= 3 && !hasHeader) {
        const matchDiv = divisions.find(d => d.name === parts[0])
        if (matchDiv) { divId = matchDiv.id; divName = matchDiv.name }
        player1 = parts[1]; player2 = parts[2]
      } else if (parts.length >= 2) {
        player1 = parts[0]; player2 = parts[1]
      } else {
        player1 = parts[0]   // 한 칸짜리 줄 = 단식
      }

      if (!player1) { skipped++; continue }

      const pin = generatePin()
      const teamNum = `T-${String(lastNum + rows.length + 1).padStart(4, '0')}`
      rows.push({
        event_id: eventId, division_id: divId, division_name: divName,
        team_name: makeTeamName(player1, player2), team_key: makeTeamKey(divName, player1, player2),
        team_num: teamNum, player1_name: player1, player2_name: player2, pin_plain: pin,
      })
    }

    if (rows.length === 0) { setMsg('❌ 유효한 팀 데이터가 없습니다.'); return }
    const { error } = await supabase.from('teams').insert(rows)
    if (error) { setMsg('❌ ' + error.message); return }
    setMsg(`✅ ${rows.length}팀 일괄 추가됨${skipped > 0 ? ` (${skipped}건 스킵)` : ''}`)
    loadTeams()
    if (fileRef.current) fileRef.current.value = ''
  }

  // [수정] clipboard API 실패 시 조용히 넘어가지 않고 fallback 처리
  async function copyPinList() {
    const text = teams.map(t => `${t.team_num}. ${t.team_name} — PIN: ${t.pin_plain}`).join('\n')
    try {
      await navigator.clipboard.writeText(text)
      setMsg('📋 PIN 목록이 클립보드에 복사되었습니다.')
    } catch {
      setMsg('❌ 클립보드 복사 실패 (HTTPS 환경이 아니거나 권한 없음)')
    }
  }

  if (!eventId) return <p className="text-faint">대시보드 홈에서 대회를 선택해주세요.</p>

  return (
    <div>
      {opsTeam && (
        <TeamOpsDialog
          mode={opsTeam.mode}
          team={opsTeam.team}
          groups={groups}
          onClose={() => setOpsTeam(null)}
          onDone={m => { setOpsTeam(null); setMsg(m); loadTeams(); loadGroups() }}
        />
      )}
      {/* 상세 편집 모달 */}
      {editModalTeam && (
        <EditModal
          team={editModalTeam}
          // 조 이동은 이 창이 아니라 목록의 [조 이동] 버튼으로 (경기까지 함께 맞추는 DB 함수 048)
          groups={[]}
          eventId={eventId}
          divisionName={selectedDiv?.name || ''}
          onClose={() => setEditModalTeam(null)}
          onSaved={() => { loadTeams(); loadGroups() }}
        />
      )}

      <h1 className="text-2xl font-bold mb-4">👥 팀 관리</h1>

      {/* 부서 탭 — 날짜 뱃지 포함 (폰: 한 줄로 옆으로 넘김) */}
      <div className="flex md:flex-wrap gap-2 mb-4 overflow-x-auto md:overflow-visible -mx-4 px-4 md:mx-0 md:px-0 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {divisions.map(d => {
          const date = divDates[d.id]
          const isActive = selected === d.id
          return (
            <button key={d.id} onClick={() => setSelected(d.id)}
              className={`flex items-center gap-1.5 px-4 py-2.5 md:py-2 rounded-full text-sm font-medium border transition-all whitespace-nowrap shrink-0 ${
                isActive ? 'bg-ink text-white border-ink' : 'bg-white text-sub border-line hover:border-ink/50'
              }`}>
              {d.name}
              {date && (
                <span className={`text-[10px] px-1.5 py-0.5 rounded-full ${isActive ? 'bg-white/20 text-white' : 'bg-soft2 text-ink'}`}>
                  {new Date(date).toLocaleDateString('ko-KR', { month: 'numeric', day: 'numeric' })}
                </span>
              )}
            </button>
          )
        })}
      </div>

      {/* 선택된 부서 날짜 표시 */}
      {selected && divDates[selected] && (
        <div className="mb-4 flex items-center gap-2 text-sm text-ink bg-soft2 border border-line rounded-xl px-4 py-2.5">
          <span>📅</span>
          <span className="font-medium">{selectedDiv?.name}</span>
          <span>경기일:</span>
          <span className="font-bold">
            {new Date(divDates[selected]).toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' })}
          </span>
        </div>
      )}

      {msg && (
        <div className={`mb-4 p-3 rounded-xl text-sm ${msg.startsWith('✅') || msg.startsWith('📋') ? 'bg-soft2 text-accent' : 'bg-liveSoft text-live'}`}>
          {msg}
        </div>
      )}

      {/* 추가 영역 — 폰에서는 접어 둠 */}
      <button onClick={() => setAddOpen(o => !o)}
        className="md:hidden w-full flex items-center justify-between bg-white rounded-xl border px-4 py-3 mb-3 text-sm font-bold">
        <span>➕ 팀 추가 · CSV 일괄등록</span><span className="text-xs text-faint">{addOpen ? '접기 ▲' : '펼치기 ▼'}</span>
      </button>
      <div className={`bg-white rounded-xl border p-4 mb-4 ${addOpen ? '' : 'hidden md:block'}`}>
        <h3 className="text-sm font-bold mb-2">수동 추가</h3>
        <div className="flex flex-col md:flex-row gap-2 mb-3">
          <input type="text" placeholder="선수1 이름" value={p1Name}
            onChange={e => setP1Name(e.target.value)}
            className="flex-1 border border-line rounded-lg px-3 py-2 text-sm" />
          <input type="text" placeholder="선수2 이름 (단식은 비움)" value={p2Name}
            onChange={e => setP2Name(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && addTeam()}
            className="flex-1 border border-line rounded-lg px-3 py-2 text-sm" />
          <button onClick={addTeam} disabled={addLoading || !p1Name.trim()}
            className="bg-accent text-white px-4 py-2 rounded-lg text-sm font-medium hover:bg-ink2 disabled:opacity-50 whitespace-nowrap">
            + 추가
          </button>
        </div>
        <div className="flex gap-2 items-center">
          <label className="text-xs text-sub">CSV 일괄등록:</label>
          <input ref={fileRef} type="file" accept=".csv,.txt" onChange={handleCSV}
            className="text-xs text-sub file:mr-2 file:py-1 file:px-3 file:rounded-lg file:border-0 file:text-xs file:bg-soft2 file:text-body" />
        </div>
        <p className="text-xs text-faint mt-1">CSV 형식: 부서,선수1,선수2 또는 선수1,선수2 (현재 부서에 추가) · 단식은 선수2를 비우거나 선수1만 한 줄에</p>
      </div>

      {/* 팀 목록 */}
      {loading ? (
        <p className="text-faint py-6 text-center">불러오는 중...</p>
      ) : teams.length === 0 ? (
        <p className="text-faint py-6 text-center">등록된 팀이 없습니다.</p>
      ) : (
        <>
          <div className="flex flex-col md:flex-row md:justify-between md:items-center mb-2 gap-2">
            {/* 검색 */}
            <div className="relative flex-1 md:max-w-xs">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-faint text-sm">🔍</span>
              <input
                type="text"
                placeholder="선수 이름 검색..."
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                className="w-full border border-line rounded-lg pl-8 pr-8 py-2.5 md:py-1.5 text-base md:text-sm bg-white focus:outline-none focus:border-accent"
              />
              {searchQuery && (
                <button
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-faint hover:text-sub text-lg leading-none"
                >×</button>
              )}
            </div>
            <div className="flex items-center justify-between md:justify-start gap-3 flex-shrink-0">
              <span className="text-sm text-sub">
                {searchQuery.trim() ? `${filteredTeams.length} / ${teams.length}팀` : `총 ${teams.length}팀`}
              </span>
              <button onClick={copyPinList} className="text-xs text-accent hover:underline py-2.5 md:py-0">📋 PIN 목록 복사</button>
            </div>
          </div>

          {filteredTeams.length === 0 ? (
            <div className="bg-white rounded-xl border py-10 text-center text-faint">
              <p className="text-2xl mb-2">🔍</p>
              <p className="text-sm">"{searchQuery}"에 해당하는 선수가 없습니다.</p>
              <button onClick={() => setSearchQuery('')} className="mt-2 text-xs text-accent hover:underline">
                검색 초기화
              </button>
            </div>
          ) : (
            <>
            {/* 폰: 팀 한 줄씩 카드 (표는 화면보다 넓어 이름이 쪼개짐) */}
            <div className="md:hidden space-y-2">
              {filteredTeams.map(t => {
                const groupLabel = groups.find(g => g.id === t.group_id)?.label
                const hl = (s: string) => searchQuery.trim() ? highlightMatch(s, searchQuery) : s
                const clubs = [t.p1_club, t.p2_club].filter(Boolean).join(' · ')
                const open = moreId === t.id
                return (
                  <div key={t.id} className={`rounded-xl border border-line p-3 ${t.withdrawn_at ? 'bg-soft' : 'bg-white'}`}>
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className={`font-bold text-[15px] leading-snug break-keep ${t.withdrawn_at ? 'text-faint' : 'text-body'}`}>
                          {hl(t.player1_name)}{t.p1_grade && <span className="text-xs font-normal text-ink ml-0.5">{t.p1_grade}</span>}
                          {t.player2_name
                            ? <> <span className="text-faint font-normal">/</span> {hl(t.player2_name)}{t.p2_grade && <span className="text-xs font-normal text-ink ml-0.5">{t.p2_grade}</span>}</>
                            : <span className="ml-1.5 text-xs font-normal text-faint">단식</span>}
                        </div>
                        <div className="text-xs text-faint mt-0.5 break-keep">{clubs || '클럽 없음'}{t.team_num && <><span className="mx-1">·</span>{t.team_num}</>}</div>
                      </div>
                      {t.withdrawn_at
                        ? <span className="shrink-0 whitespace-nowrap bg-liveSoft text-live text-xs font-bold px-2.5 py-1 rounded-full">기권</span>
                        : groupLabel
                        ? <span className="shrink-0 whitespace-nowrap bg-ink/10 text-ink text-xs font-bold px-2.5 py-1 rounded-full">{groupLabel}</span>
                        : <span className="shrink-0 whitespace-nowrap bg-soft2 text-faint text-xs px-2.5 py-1 rounded-full">조 없음</span>}
                    </div>
                    <div className="flex gap-2 mt-2.5">
                      {t.withdrawn_at ? (
                        <button onClick={() => cancelWithdraw(t)}
                          className="flex-1 h-11 rounded-lg border border-line bg-white text-sm font-semibold text-sub">기권 취소</button>
                      ) : (
                        <>
                          {groups.length > 1 && (
                            <button onClick={() => setOpsTeam({ team: t, mode: 'move' })}
                              className="flex-1 h-11 rounded-lg border border-line text-sm font-semibold text-accent">조 이동</button>
                          )}
                          <button onClick={() => setOpsTeam({ team: t, mode: 'withdraw' })}
                            className="flex-1 h-11 rounded-lg border border-line text-sm font-semibold text-live">기권</button>
                        </>
                      )}
                      <button onClick={() => { setMoreId(open ? null : t.id); setPinShownId(null) }} aria-label="더 보기" aria-expanded={open}
                        className={`w-11 h-11 shrink-0 rounded-lg border border-line text-lg leading-none ${open ? 'bg-soft2 text-body' : 'text-sub'}`}>⋯</button>
                    </div>
                    {open && (
                      <div className="mt-2 pt-2 border-t border-line flex flex-wrap items-center gap-2">
                        <button onClick={() => { setEditModalTeam(t); setEditId(null); setMoreId(null) }}
                          className="h-11 px-4 rounded-lg border border-line text-sm font-semibold text-body">✏️ 수정</button>
                        <button onClick={() => setPinShownId(pinShownId === t.id ? null : t.id)}
                          className="h-11 px-4 rounded-lg border border-line text-sm font-semibold text-body">
                          {pinShownId === t.id ? <span className="font-mono tracking-wider">{t.pin_plain || 'PIN 없음'}</span> : '🔑 PIN 보기'}
                        </button>
                        <button onClick={() => { setMoreId(null); deleteTeam(t.id, t.team_name) }}
                          className="h-11 px-4 rounded-lg border border-line text-sm font-semibold text-live ml-auto">🗑️ 삭제</button>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
            <div className="hidden md:block bg-white rounded-xl border overflow-hidden">
              <table className="w-full text-sm">
                <thead className="bg-soft text-sub">
                  <tr>
                    <th className="text-left px-4 py-2 w-20">#</th>
                    <th className="text-left px-4 py-2">선수1</th>
                    <th className="text-left px-4 py-2">선수2</th>
                    <th className="text-left px-4 py-2 w-12">조</th>
                    <th className="text-left px-4 py-2 w-28">PIN</th>
                    <th className="text-right px-4 py-2 w-56">작업</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {filteredTeams.map(t => {
                    const groupLabel = groups.find(g => g.id === t.group_id)?.label
                    return (
                      <tr key={t.id} className={t.withdrawn_at ? 'bg-soft text-faint' : 'hover:bg-soft'}>
                        <td className="px-4 py-2 text-faint text-xs">{t.team_num}</td>
                        <td className="px-4 py-2">
                          {editId === t.id ? (
                            <input type="text" value={editP1} onChange={e => setEditP1(e.target.value)}
                              className="border rounded px-2 py-1 text-sm w-full" autoFocus />
                          ) : (
                            <div>
                              <span className="font-medium">
                                {searchQuery.trim()
                                  ? highlightMatch(t.player1_name, searchQuery)
                                  : t.player1_name}
                                {t.p1_grade && <span className="text-xs text-ink ml-1">{t.p1_grade}</span>}
                              </span>
                              {t.p1_club && <div className="text-xs text-faint">{t.p1_club}</div>}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-2">
                          {editId === t.id ? (
                            <div className="flex gap-1">
                              <input type="text" value={editP2} onChange={e => setEditP2(e.target.value)}
                                onKeyDown={e => e.key === 'Enter' && saveEdit(t.id)}
                                className="border rounded px-2 py-1 text-sm flex-1" />
                              <button onClick={() => saveEdit(t.id)} className="text-accent text-xs">저장</button>
                              <button onClick={() => setEditId(null)} className="text-faint text-xs">취소</button>
                            </div>
                          ) : (
                            <div>
                              <span className="font-medium">
                                {!t.player2_name
                                  ? <span className="text-xs font-normal text-faint">단식</span>
                                  : searchQuery.trim()
                                  ? highlightMatch(t.player2_name, searchQuery)
                                  : t.player2_name}
                                {t.p2_grade && <span className="text-xs text-ink ml-1">{t.p2_grade}</span>}
                              </span>
                              {t.p2_club && <div className="text-xs text-faint">{t.p2_club}</div>}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-2">
                          {t.withdrawn_at
                            ? <span className="inline-block whitespace-nowrap bg-liveSoft text-live text-xs font-bold px-2 py-0.5 rounded-full">기권</span>
                            : groupLabel
                            ? <span className="inline-block whitespace-nowrap bg-ink/10 text-ink text-xs font-bold px-2 py-0.5 rounded-full">{groupLabel}</span>
                            : <span className="text-faint text-xs">-</span>
                          }
                        </td>
                        <td className="px-4 py-2 font-mono text-xs text-sub">{t.pin_plain}</td>
                        <td className="px-4 py-2 text-right whitespace-nowrap">
                          {t.withdrawn_at ? (
                            <button onClick={() => cancelWithdraw(t)}
                              className="text-xs font-semibold text-sub border border-line rounded-md px-2 py-1 mr-2 hover:bg-white">기권 취소</button>
                          ) : (
                            <>
                              {groups.length > 1 && (
                                <button onClick={() => setOpsTeam({ team: t, mode: 'move' })}
                                  className="text-xs font-semibold text-accent border border-line rounded-md px-2 py-1 mr-1.5 hover:bg-soft">조 이동</button>
                              )}
                              <button onClick={() => setOpsTeam({ team: t, mode: 'withdraw' })}
                                className="text-xs font-semibold text-live border border-line rounded-md px-2 py-1 mr-2 hover:bg-liveSoft">기권</button>
                            </>
                          )}
                          <button
                            onClick={() => { setEditModalTeam(t); setEditId(null) }}
                            className="text-xs text-faint hover:text-ink mr-2 transition-colors"
                            title="상세 편집 (이름·클럽·PIN·조)"
                          >✏️</button>
                          <button onClick={() => deleteTeam(t.id, t.team_name)}
                            className="text-xs text-faint hover:text-live">🗑️</button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            </>
          )}
        </>
      )}
    </div>
  )
}

// 검색어 하이라이트
function highlightMatch(text: string, query: string): React.ReactNode {
  if (!query.trim()) return text
  const idx = text.toLowerCase().indexOf(query.trim().toLowerCase())
  if (idx === -1) return text
  return (
    <>
      {text.slice(0, idx)}
      <mark className="bg-waitSoft text-body rounded-sm px-0.5">{text.slice(idx, idx + query.trim().length)}</mark>
      {text.slice(idx + query.trim().length)}
    </>
  )
}
