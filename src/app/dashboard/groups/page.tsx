'use client'
import { useEffect, useState, useCallback } from 'react'
import { ifVisible } from '@/lib/polling'
import { supabase } from '@/lib/supabase'
import { requestSlotCheck } from '@/lib/slot-check'
import { useEventId, useDivisions, DivisionTabs } from '@/components/useDashboard'
import SeedPanel, { type SeedCandidate } from '@/components/SeedPanel'
import { calcGroupDistribution, saveSeeds } from '@/lib/seed'
import { authHeaders } from '@/lib/auth-headers'
import { parseScorePair } from '@/lib/score'
import DivisionOverview from '@/components/DivisionOverview'
import { computeLeagueStandings, fullLeagueMatchCount, leaguePlacement } from '@/lib/league'

interface GroupMember {
  id: string
  team_id: string
  team_name: string
  seed: number
  checked_in: boolean
  checked_in_at: string | null
}

interface GroupData {
  id: string; label: string; num: number
  members: GroupMember[]
}

// 조별 경기 결과 기반 순위 정보
interface GroupStanding {
  team_id: string
  team_name: string
  wins: number
  losses: number
  game_diff: number  // 게임 득실
  rank: number | null  // null = 동률 미결정
}

export default function GroupsPage() {
  const eventId = useEventId()
  const { divisions, selected, setSelected } = useDivisions(eventId)
  const [groups, setGroups] = useState<GroupData[]>([])
  const [loading, setLoading] = useState(true)
  const [msg, setMsg] = useState('')
  const [generating, setGenerating] = useState(false)
  const [groupSize, setGroupSize] = useState(4)
  // 시드 후보 = 이 부서의 전체 팀
  const [divTeams, setDivTeams] = useState<SeedCandidate[]>([])

  // 조별 순위 데이터
  const [standings, setStandings] = useState<Record<string, GroupStanding[]>>({})
  // 조별 경기 완료 여부
  const [groupDone, setGroupDone] = useState<Record<string, boolean>>({})
  // 수동 순위 지정 모달
  // positions: 풀리그 동률일 때 그 팀들이 차지하는 순위 자리 (예: 2·3위)
  const [rankModal, setRankModal] = useState<{ groupId: string; groupLabel: string; teams: GroupStanding[]; positions?: number[] } | null>(null)
  // 이 부서 진행방식 (divisions.format) — 풀리그면 부서 전체가 한 조('리그'), 본선 없음
  const [divFormat, setDivFormat] = useState<string | null>(null)
  const isLeague = divFormat === 'full_league'
  const [overviewKey, setOverviewKey] = useState(0)
  // 수동 순위 지정 상태 (team_id → rank)
  const [manualRanks, setManualRanks] = useState<Record<string, number>>({})
  const [savingRank, setSavingRank] = useState(false)
  // 슬롯 채우기
  const [fillingGroup, setFillingGroup] = useState<string | null>(null)
  // 폰 전용: 설정 영역과 조를 접어 둔다 (조 13개면 화면 12장 분량이라)
  const [toolsOpen, setToolsOpen] = useState(false)
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({})

  const loadGroups = useCallback(async () => {
    if (!eventId || !selected) return
    setLoading(true)
    try {
      const { data: divRow } = await supabase.from('divisions').select('*').eq('id', selected).single()
      const league = (divRow as any)?.format === 'full_league'
      setDivFormat((divRow as any)?.format ?? null)

      const { data: teamList } = await supabase.from('teams').select('id, team_name, seed_number')
        .eq('event_id', eventId).eq('division_id', selected)
      setDivTeams((teamList || []).map((t: any) => ({ id: t.id, name: t.team_name, seed: t.seed_number ?? null })))

      const { data: rows } = await supabase.from('v_group_board').select('*')
        .eq('event_id', eventId).eq('division_id', selected)
        .order('group_num').order('team_num')

      const teamIds = [...new Set((rows || []).map((r: any) => r.team_id))]
      const checkedInMap = new Map<string, { checked_in: boolean; checked_in_at: string | null; seed: number }>()

      if (teamIds.length > 0) {
        const { data: teamRows } = await supabase
          .from('teams').select('id, checked_in, checked_in_at, seed_number').in('id', teamIds)
        for (const t of (teamRows || [])) {
          checkedInMap.set(t.id, { checked_in: t.checked_in ?? false, checked_in_at: t.checked_in_at ?? null, seed: t.seed_number ?? 0 })
        }
      }

      const map = new Map<string, GroupData>()
      for (const r of (rows || [])) {
        if (!map.has(r.group_id)) {
          map.set(r.group_id, { id: r.group_id, label: r.group_label, num: r.group_num, members: [] })
        }
        const ci = checkedInMap.get(r.team_id)
        map.get(r.group_id)!.members.push({
          id: r.member_id, team_id: r.team_id, team_name: r.team_name,
          seed: ci?.seed ?? 0,
          checked_in: ci?.checked_in ?? false, checked_in_at: ci?.checked_in_at ?? null,
        })
      }
      // ✅ 조 내 순번(seq)으로 정렬 — 화면의 1·2·3번 = 경기 생성 순서(1v2→1v3→2v3)의 기준
      //    (seq 컬럼이 없거나 옛 조편성이라 null이면 기존 순서 유지)
      const groupIdsForSeq = Array.from(map.keys())
      if (groupIdsForSeq.length > 0) {
        const { data: seqRows, error: seqErr } = await supabase
          .from('group_members').select('team_id, seq').in('group_id', groupIdsForSeq)
        if (!seqErr && seqRows) {
          const seqMap = new Map<string, number>()
          for (const sr of seqRows as any[]) if (sr.seq != null) seqMap.set(sr.team_id, sr.seq)
          for (const g of map.values()) {
            g.members = g.members
              .map((m, i) => ({ m, i }))
              .sort((a, b) => ((seqMap.get(a.m.team_id) ?? 999) - (seqMap.get(b.m.team_id) ?? 999)) || (a.i - b.i))
              .map(x => x.m)
          }
        }
      }
      const groupList = Array.from(map.values()).sort((a, b) => a.num - b.num)
      setGroups(groupList)

      // 조별 경기 결과 로드
      if (groupList.length > 0) {
        await loadStandings(groupList, league)
      } else {
        setStandings({}); setGroupDone({})
      }
    } finally {
      setLoading(false)
    }
  }, [eventId, selected])

  // 조별 순위 계산 (클라이언트에서 직접 계산)
  async function loadStandings(groupList: GroupData[], league: boolean) {
    if (!eventId || !selected) return

    // 해당 부서 조별 경기 전체 조회
    const { data: matchData } = await supabase
      .from('matches')
      .select('id, group_id, status, score, team_a_id, team_b_id, winner_team_id')
      .eq('event_id', eventId)
      .eq('division_id', selected)
      .eq('stage', 'GROUP')

    const matches = matchData || []
    const newStandings: Record<string, GroupStanding[]> = {}
    const newGroupDone: Record<string, boolean> = {}

    // 풀리그: 승수 → 승자승 → 게임득실 → 수동 순위(group_members.manual_rank)
    let manualMap = new Map<string, number | null>()
    if (league) {
      const { data: mr } = await supabase.from('group_members').select('team_id, manual_rank')
        .in('group_id', groupList.map(g => g.id))
      manualMap = new Map((mr || []).map((r: any) => [r.team_id, r.manual_rank ?? null]))
    }

    for (const g of groupList) {
      const gMatches = matches.filter(m => m.group_id === g.id)
      const finished = gMatches.filter(m => m.status === 'FINISHED')
      const allDone = gMatches.length > 0 && gMatches.every(m => m.status === 'FINISHED')
      newGroupDone[g.id] = allDone

      if (league) {
        newStandings[g.id] = computeLeagueStandings(
          g.members.map(m => ({ team_id: m.team_id, team_name: m.team_name, manual_rank: manualMap.get(m.team_id) ?? null })),
          gMatches,
        )
        continue
      }

      // 팀별 통계 계산
      const stats: Record<string, { wins: number; losses: number; gf: number; ga: number }> = {}
      for (const mem of g.members) {
        stats[mem.team_id] = { wins: 0, losses: 0, gf: 0, ga: 0 }
      }

      for (const m of finished) {
        if (!m.score || m.score === 'BYE') continue
        // ✅ 점수는 "승자 먼저"로 저장되는 경우가 대부분(선수 PIN RPC가 그렇게 기록) → 위치가 아니라
        //    승자 기준으로 읽는다: 승자 = 큰 수, 패자 = 작은 수. (두 저장 방식 모두에 안전)
        //    w.o("w.o", "3:2 w.o")는 승패만 세고 게임 득실은 0 (DB 순위 계산과 같음)
        const [n1, n2] = parseScorePair(m.score) ?? [0, 0]
        const hi = Math.max(n1, n2), lo = Math.min(n1, n2)
        const aScore = m.winner_team_id === m.team_b_id ? lo : hi
        const bScore = m.winner_team_id === m.team_b_id ? hi : lo

        // team_a
        if (m.team_a_id && stats[m.team_a_id] !== undefined) {
          stats[m.team_a_id].gf += aScore
          stats[m.team_a_id].ga += bScore
          if (m.winner_team_id === m.team_a_id) stats[m.team_a_id].wins++
          else stats[m.team_a_id].losses++
        }
        // team_b
        if (m.team_b_id && stats[m.team_b_id] !== undefined) {
          stats[m.team_b_id].gf += bScore
          stats[m.team_b_id].ga += aScore
          if (m.winner_team_id === m.team_b_id) stats[m.team_b_id].wins++
          else stats[m.team_b_id].losses++
        }
      }

      // 순위 계산 (wins → game_diff)
      const teamList = g.members.map(mem => ({
        team_id: mem.team_id,
        team_name: mem.team_name,
        wins: stats[mem.team_id]?.wins ?? 0,
        losses: stats[mem.team_id]?.losses ?? 0,
        game_diff: (stats[mem.team_id]?.gf ?? 0) - (stats[mem.team_id]?.ga ?? 0),
        rank: null as number | null,
      }))

      // 정렬: wins DESC, game_diff DESC
      const sorted = [...teamList].sort((a, b) =>
        b.wins !== a.wins ? b.wins - a.wins : b.game_diff - a.game_diff
      )

      // 동률 체크: 같은 wins + game_diff면 rank=null
      let rank = 1
      for (let i = 0; i < sorted.length; i++) {
        const prev = sorted[i - 1]
        if (i > 0 && sorted[i].wins === prev.wins && sorted[i].game_diff === prev.game_diff) {
          sorted[i].rank = null  // 동률 — 수동 지정 필요
          sorted[i - 1].rank = null
        } else {
          sorted[i].rank = rank
        }
        rank++
      }

      newStandings[g.id] = sorted
    }

    setStandings(newStandings)
    setGroupDone(newGroupDone)
  }

  useEffect(() => { loadGroups() }, [loadGroups])

  useEffect(() => {
    if (!eventId || !selected) return
    const iv = setInterval(ifVisible(() => loadGroups()), 30000)
    return () => clearInterval(iv)
  }, [loadGroups])

  // 기권 처리된 팀(048)이 있으면 조를 새로 만들 때 다시 들어가므로 막는다 (칸이 아직 없는 DB 면 그냥 통과)
  async function blockedByWithdrawn(): Promise<boolean> {
    const { data, error } = await supabase.from('teams').select('team_name')
      .eq('event_id', eventId).eq('division_id', selected).not('withdrawn_at', 'is', null)
    if (error || !data || data.length === 0) return false
    setMsg(`❌ 기권 처리된 팀이 ${data.length}팀 있습니다 (${data.map((t: any) => t.team_name).join(', ')}). 조를 새로 만들면 이 팀들도 다시 들어갑니다. 팀 관리에서 삭제하거나 기권을 취소한 뒤 만들어 주세요.`)
    return true
  }

  // 예선 경기가 남아 있는데 조를 다시 만들면 옛 경기가 주인 없이 남는다 → 먼저 조편성 삭제를 하게 한다
  async function blockedByGroupMatches(): Promise<boolean> {
    const { data, error } = await supabase.from('matches').select('status, score')
      .eq('event_id', eventId).eq('division_id', selected).eq('stage', 'GROUP')
    if (error || !data || data.length === 0) return false
    const started = data.filter((m: any) => m.status !== 'PENDING' || m.score).length
    setMsg(started
      ? `❌ 이 부서에는 이미 시작됐거나 끝난 예선 경기가 ${started}개 있습니다. 조를 다시 만들 수 없습니다.`
      : `❌ 이 부서에 예선 경기가 ${data.length}개 있습니다. 조를 다시 만들면 이 경기들이 주인 없이 남습니다. 아래 [조편성 삭제]를 먼저 누른 뒤 다시 만들어 주세요.`)
    return true
  }

  async function generateGroups() {
    if (await blockedByWithdrawn()) return
    if (await blockedByGroupMatches()) return
    const seedCount = divTeams.filter(t => t.seed != null).length
    const groupCount = calcGroupDistribution(divTeams.length, groupSize).length
    // 전체 랭킹제(전 팀 시드)는 허용 — 서버가 순위대로 지그재그 배치
    if (seedCount > groupCount && seedCount !== divTeams.length) {
      setMsg(`❌ 시드(${seedCount}팀)가 조 수(${groupCount}개)보다 많습니다. 시드 수를 줄이거나 조당 인원을 줄여주세요.`)
      return
    }
    setGenerating(true); setMsg('')
    const { data, error } = await supabase.rpc('rpc_generate_groups', {
      p_event_id: eventId, p_division_id: selected, p_group_size: groupSize,
    })
    setGenerating(false)
    if (error) { setMsg('❌ ' + error.message); return }
    setMsg(`✅ 조편성 완료! ${data?.groups_created || ''}개 조 생성`)
    loadGroups()
  }

  async function generateGroupMatches() {
    setGenerating(true); setMsg('')
    const { data, error } = await supabase.rpc('rpc_generate_group_matches', {
      p_event_id: eventId, p_division_id: selected,
    })
    setGenerating(false)
    if (error) { setMsg('❌ ' + error.message); return }
    setMsg(`✅ 조별 경기 생성 완료! ${data?.matches_created || ''}경기`)
  }

  // 풀리그: 부서 전체를 한 조('리그')로 + 서로 한 번씩 경기 생성 (원형 대진 순서)
  async function generateLeague() {
    if (await blockedByWithdrawn()) return
    const n = divTeams.length
    if (!confirm(`${n}팀 풀리그를 만듭니다. (${fullLeagueMatchCount(n)}경기 · 팀당 ${n - 1}경기)\n본선 없이 리그 순위로 입상이 정해집니다.`)) return
    setGenerating(true); setMsg('')
    const { data, error } = await supabase.rpc('rpc_generate_league', { p_event_id: eventId, p_division_id: selected })
    setGenerating(false)
    if (error) { setMsg('❌ ' + error.message); return }
    setMsg(`✅ 풀리그 생성 완료! ${data?.teams}팀 · ${data?.matches_created}경기`)
    setOverviewKey(k => k + 1)
    loadGroups()
  }

  async function deleteAllGroups() {
    if (!confirm('현재 부서의 모든 조편성을 삭제하시겠습니까? (조별 경기도 함께 삭제됩니다)')) return
    setMsg('')
    const groupIds = groups.map(g => g.id)
    if (groupIds.length === 0) return
    // 시작됐거나 끝난 예선 경기가 있으면 지우지 않는다 (결과가 사라짐)
    const { data: played } = await supabase.from('matches').select('id')
      .eq('event_id', eventId).eq('division_id', selected).eq('stage', 'GROUP').or('status.neq.PENDING,score.not.is.null')
    if (played && played.length > 0) { setMsg(`❌ 이미 시작됐거나 끝난 예선 경기가 ${played.length}개 있어 조편성을 삭제할 수 없습니다.`); return }
    await supabase.from('group_members').delete().in('group_id', groupIds)
    await supabase.from('matches').delete().eq('event_id', eventId).eq('division_id', selected).eq('stage', 'GROUP')
    await supabase.from('groups').delete().in('id', groupIds)
    setMsg('✅ 조편성 삭제됨')
    setOverviewKey(k => k + 1)
    loadGroups()
  }

  // 수동 순위 지정 모달 열기
  function openRankModal(g: GroupData) {
    const st = standings[g.id] || []
    if (isLeague) {
      // 풀리그: 승수·승자승·득실까지 같은 팀들만, 그 팀들이 차지하는 자리 안에서 순서를 정한다
      const rows = st as any[]
      const tiedIdx = rows.map((r, i) => (r.tied ? i : -1)).filter(i => i >= 0)
      const teams = tiedIdx.map(i => rows[i])
      const init: Record<string, number> = {}
      teams.forEach((s: any, k: number) => { init[s.team_id] = s.rank ?? 0 })
      setManualRanks(init)
      setRankModal({ groupId: g.id, groupLabel: g.label, teams, positions: tiedIdx.map(i => i + 1) })
      return
    }
    const initRanks: Record<string, number> = {}
    // 이미 rank가 있는 팀은 그대로, null인 팀만 초기화
    st.forEach((s, i) => { initRanks[s.team_id] = s.rank ?? (i + 1) })
    setManualRanks(initRanks)
    setRankModal({ groupId: g.id, groupLabel: g.label, teams: st })
  }

  // 수동 순위 저장 → rpc_fill_tournament_slots 호출
  async function saveManualRanks() {
    if (!rankModal) return
    const { groupId, groupLabel } = rankModal

    // 순위 중복 체크
    const rankValues = Object.values(manualRanks)
    const unique = new Set(rankValues)
    if (unique.size !== rankValues.length) {
      setMsg('❌ 중복된 순위가 있습니다. 각 팀에 다른 순위를 지정해주세요.')
      return
    }

    setSavingRank(true)
    if (isLeague) {
      try {
        for (const [teamId, rank] of Object.entries(manualRanks)) {
          const { error } = await supabase.from('group_members').update({ manual_rank: rank })
            .eq('group_id', groupId).eq('team_id', teamId)
          if (error) { setMsg('❌ 순위 저장 실패: ' + error.message); return }
        }
        setMsg(`✅ ${groupLabel} 순위 확정`)
        setRankModal(null)
        loadGroups()
      } finally { setSavingRank(false) }
      return
    }
    try {
      // group_members 테이블에 manual_rank 저장 (없으면 matches winner 기반으로 처리)
      // 실제로는 qualifier_label 매칭을 위해 순위대로 wins를 조작하는 대신
      // rpc_fill_tournament_slots를 직접 호출하되, 순위를 파라미터로 넘김
      // → 가장 간단한 방법: group_members에 rank 컬럼이 없으므로
      //   matches의 winner 데이터를 수동 순위로 override하는 RPC 호출
      const { data, error } = await supabase.rpc('rpc_fill_tournament_slots_manual', {
        p_event_id:   eventId,
        p_group_id:   groupId,
        p_rank_order: Object.entries(manualRanks)
          .sort((a, b) => a[1] - b[1])
          .map(([team_id]) => team_id),
      })

      if (error) {
        // rpc_fill_tournament_slots_manual이 없으면 일반 fill 호출
        if (error.message.includes('does not exist') || error.code === '42883') {
          const { data: fillData, error: fillError } = await supabase.rpc('rpc_fill_tournament_slots', {
            p_event_id: eventId,
            p_group_id: groupId,
          })
          if (fillError) { setMsg('❌ ' + fillError.message); return }
          setMsg(`✅ ${groupLabel} 본선 진출 확정! (자동 순위 적용)`)
        } else {
          setMsg('❌ ' + error.message); return
        }
      } else {
        setMsg(`✅ ${groupLabel} 수동 순위 확정 및 본선 슬롯 채우기 완료!`)
      }

      requestSlotCheck(eventId)
      setRankModal(null)
      loadGroups()
    } finally {
      setSavingRank(false)
    }
  }

  // 본선 슬롯 자동 채우기 (자동 순위로)
  async function fillSlots(groupId: string, groupLabel: string) {
    setFillingGroup(groupId)
    setMsg('')
    const { data, error } = await supabase.rpc('rpc_fill_tournament_slots', {
      p_event_id: eventId,
      p_group_id: groupId,
    })
    setFillingGroup(null)
    if (error) { setMsg('❌ ' + error.message); return }
    if (!data?.success) { setMsg('❌ ' + (data?.error || '실패')); return }
    setMsg(
      `✅ ${groupLabel} 본선 슬롯 채우기 완료!` +
      ` (채움 ${data.filled}개${data.remaining_tbd > 0 ? ` · 남은 TBD ${data.remaining_tbd}` : ' · 모든 TBD 해소'})`
    )
    requestSlotCheck(eventId)
    loadGroups()
  }

  const allMembers = groups.flatMap(g => g.members)
  const checkedCount = allMembers.filter(m => m.checked_in).length
  const totalCount = allMembers.length

  function formatTime(iso: string) {
    return new Date(iso).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })
  }

  if (!eventId) return <p className="text-faint">대시보드 홈에서 대회를 선택해주세요.</p>

  return (
    <div>
      <div className="flex items-center justify-between mb-4">
        <h1 className="text-2xl font-bold">🎯 조편성</h1>
        {totalCount > 0 && (
          <div className="flex items-center gap-2">
            <div className="bg-soft2 border border-accent/30 rounded-xl px-4 py-2 text-center">
              <span className="text-lg font-black text-accent">{checkedCount}</span>
              <span className="text-faint text-sm"> / {totalCount}</span>
              <span className="text-xs text-faint ml-1">참석</span>
            </div>
            <button onClick={loadGroups}
              className="text-xs text-faint hover:text-sub bg-soft2 px-3 py-2 rounded-lg">↺</button>
          </div>
        )}
      </div>

      <DivisionOverview eventId={eventId} kind="individual" selected={selected} onSelect={setSelected}
        reloadKey={overviewKey} onChanged={loadGroups} />

      <DivisionTabs divisions={divisions} selected={selected} onSelect={setSelected} />

      {msg && (
        <div className={`mb-4 p-3 rounded-xl text-sm ${msg.startsWith('✅') ? 'bg-soft2 text-accent' : 'bg-liveSoft text-live'}`}>
          {msg}
        </div>
      )}

      <button onClick={() => setToolsOpen(o => !o)}
        className="sm:hidden w-full flex items-center justify-between bg-white rounded-xl border px-4 py-3 mb-3 text-sm font-bold">
        <span>⚙️ {isLeague ? '풀리그 만들기' : '조 만들기 · 시드 설정'}</span><span className="text-xs text-faint">{toolsOpen ? '접기 ▲' : '펼치기 ▼'}</span>
      </button>
      <div className={toolsOpen ? '' : 'hidden sm:block'}>
      {/* 시드 배정 — 조편성 전에 정해 두면 예선·본선 모두 반영 */}
      {divTeams.length >= 2 && !isLeague && (
        <SeedPanel
          candidates={divTeams}
          maxSeeds={calcGroupDistribution(divTeams.length, groupSize).length}
          unit="팀"
          onSave={async ids => { await saveSeeds('teams', eventId, selected, ids); await loadGroups() }}
          loadRanking={async () => {
            const res = await fetch('/api/seed-ranking', {
              method: 'POST', headers: await authHeaders(),
              body: JSON.stringify({ event_id: eventId, division_id: selected }),
            })
            return res.json()
          }}
        />
      )}

      {/* 풀리그 도구 */}
      {isLeague && (
        <div className="bg-white rounded-xl border border-accent/30 p-4 mb-4">
          <div className="flex flex-wrap gap-3 items-center">
            <span className="text-sm font-semibold text-accent">🔁 풀리그 부서</span>
            <button onClick={generateLeague} disabled={generating || groups.length > 0 || divTeams.length < 2}
              className="bg-accent text-white px-4 py-2 rounded-lg text-sm font-medium hover:bg-ink2 disabled:opacity-50">
              {generating ? '생성 중...' : `🏆 풀리그 생성 (${divTeams.length}팀 · ${fullLeagueMatchCount(divTeams.length)}경기)`}
            </button>
            {groups.length > 0 && (
              <button onClick={deleteAllGroups}
                className="bg-liveSoft text-live px-4 py-2 rounded-lg text-sm font-medium hover:bg-liveSoft">
                🗑️ 리그 삭제
              </button>
            )}
          </div>
          <p className="text-xs text-faint mt-2">
            * 모두 서로 한 번씩 · 본선 없이 리그 순위로 입상 (1위 우승 · 2위 준우승 · 3·4위 4강{divTeams.length >= 6 ? ' · 5~8위 8강' : ''})
            · 순위: 승수 → 승자승 → 게임득실 → 직접 지정
          </p>
        </div>
      )}

      {/* 조편성 도구 */}
      {!isLeague && <div className="bg-white rounded-xl border p-4 mb-4">
        <div className="flex flex-wrap gap-3 items-center">
          <div className="flex items-center gap-2">
            <label className="text-sm text-sub">조당 인원:</label>
            <select value={groupSize} onChange={e => setGroupSize(Number(e.target.value))}
              className="border rounded-lg px-3 py-1.5 text-sm">
              {[2, 3, 4, 5, 6].map(n => <option key={n} value={n}>{n}팀</option>)}
            </select>
          </div>
          <button onClick={generateGroups} disabled={generating}
            className="bg-accent text-white px-4 py-2 rounded-lg text-sm font-medium hover:bg-ink2 disabled:opacity-50">
            {generating ? '생성 중...' : '🎲 자동 조편성'}
          </button>
          <button onClick={generateGroupMatches} disabled={generating || groups.length === 0}
            className="bg-ink text-white px-4 py-2 rounded-lg text-sm font-medium hover:bg-ink2 disabled:opacity-50">
            📋 조별 경기 생성
          </button>
          {groups.length > 0 && (
            <button onClick={deleteAllGroups}
              className="bg-liveSoft text-live px-4 py-2 rounded-lg text-sm font-medium hover:bg-liveSoft">
              🗑️ 전체 삭제
            </button>
          )}
        </div>
        <p className="text-xs text-faint mt-2">
          * 1팀 조 방지 보정 자동 적용 (2+1→3, 3+1→2+2, 4+1→3+2)
          {divTeams.some(t => t.seed != null) && (divTeams.every(t => t.seed != null)
            ? ' · 전체 랭킹제: 순위대로 지그재그 배치 (추첨 없음)'
            : ' · 시드는 서로 다른 조 첫 자리에 배치')}
        </p>
      </div>}
      </div>

      {/* 범례 */}
      {totalCount > 0 && (
        <div className="flex items-center gap-4 mb-3 px-1">
          {groups.length > 1 && (() => {
            const allOpen = groups.every(g => openGroups[g.id])
            return (
              <button onClick={() => setOpenGroups(allOpen ? {} : Object.fromEntries(groups.map(g => [g.id, true])))}
                className="sm:hidden order-last ml-auto text-xs font-semibold text-accent border border-line rounded-lg px-3 py-2 bg-white">
                {allOpen ? '모두 접기' : '모두 펼치기'}
              </button>
            )
          })()}
          <div className="flex items-center gap-1.5 text-xs text-sub">
            <span className="w-3 h-3 rounded-sm bg-soft2 border border-accent/30 inline-block" />참석 확인
          </div>
          <div className="flex items-center gap-1.5 text-xs text-faint">
            <span className="w-3 h-3 rounded-sm bg-white border border-line inline-block" />미확인
          </div>
        </div>
      )}

      {/* 조 편성 결과 */}
      {loading ? (
        <p className="text-faint text-center py-10">불러오는 중...</p>
      ) : groups.length === 0 ? (
        <p className="text-faint text-center py-10">
          {isLeague ? '아직 풀리그가 없습니다. 풀리그 생성 버튼을 눌러주세요.' : '아직 조편성이 없습니다. 자동 조편성 버튼을 눌러주세요.'}
        </p>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 sm:gap-4">
          {groups.map(g => {
            const gChecked = g.members.filter(m => m.checked_in).length
            const gStandings = standings[g.id] || []
            const isDone = groupDone[g.id] ?? false
            const hasTie = isDone && gStandings.some(s => s.rank === null)
            const allRanked = isDone && gStandings.length > 0 && gStandings.every(s => s.rank !== null)
            // 풀리그: 경기 중에도 순위표, 수동 지정한 동률은 다시 고칠 수 있게
            const leaguePlayed = isLeague && gStandings.some((s: any) => s.played > 0)
            const leagueTieEditable = isLeague && isDone && gStandings.some((s: any) => s.tied)
            const showTable = (isDone || leaguePlayed) && gStandings.length > 0

            return (
              <div key={g.id} className="bg-white rounded-xl border overflow-hidden">
                {/* 조 헤더 — 폰에서는 눌러서 접고 펼침 (동률인 조는 처음부터 펼침) */}
                <div role="button" tabIndex={0} aria-expanded={openGroups[g.id] ?? hasTie}
                  onClick={() => setOpenGroups(o => ({ ...o, [g.id]: !(o[g.id] ?? hasTie) }))}
                  onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpenGroups(o => ({ ...o, [g.id]: !(o[g.id] ?? hasTie) })) } }}
                  className={`text-white px-4 py-3 sm:py-2 font-bold text-sm flex justify-between items-center cursor-pointer sm:cursor-default ${
                  hasTie ? 'bg-wait' : isDone ? 'bg-accent' : 'bg-accent'
                }`}>
                  <div className="flex items-center gap-2">
                    <span>{g.label}</span>
                    {hasTie && <span className="text-xs bg-white/20 px-2 py-0.5 rounded-full animate-pulse">⚠️ 동률</span>}
                    {isDone && !hasTie && <span className="text-xs bg-white/20 px-2 py-0.5 rounded-full">✅ 완료</span>}
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs bg-white/20 px-2 py-0.5 rounded-full">{gChecked}/{g.members.length}</span>
                    <span className="text-white/60">{g.members.length}팀</span>
                    <span className="sm:hidden text-white/80 text-xs">{(openGroups[g.id] ?? hasTie) ? '▲' : '▼'}</span>
                  </div>
                </div>
                <div className={(openGroups[g.id] ?? hasTie) ? '' : 'hidden sm:block'}>

                {/* 순위표 (경기 완료 시) */}
                {showTable && (
                  <div className="border-b border-line bg-soft px-3 py-2">
                    <div className="text-xs text-faint mb-1.5 font-medium">
                      {isLeague ? (isDone ? '최종 순위' : '현재 순위 (진행 중)') : '경기 결과'}
                    </div>
                    {gStandings.map((s, i) => (
                      <div key={s.team_id} className={`flex items-center gap-2 py-1 text-xs ${
                        s.rank === 1 ? 'text-accent font-bold' :
                        s.rank === 2 ? 'text-ink font-medium' :
                        'text-faint'
                      }`}>
                        {/* 순위 배지 */}
                        <span className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold flex-shrink-0 ${
                          s.rank === null ? 'bg-waitSoft text-wait' :
                          s.rank === 1 ? 'bg-accent text-white' :
                          s.rank === 2 ? 'bg-ink text-white' :
                          'bg-soft2 text-sub'
                        }`}>
                          {s.rank === null ? '?' : s.rank}
                        </span>
                        <span className="flex-1 truncate">{s.team_name}</span>
                        {isLeague && isDone && s.rank != null && leaguePlacement(s.rank, gStandings.length).report !== '참가' && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-waitSoft text-wait font-bold">
                            {leaguePlacement(s.rank, gStandings.length).report}
                          </span>
                        )}
                        {isLeague && (s as any).manual && <span className="text-[10px] text-wait">지정</span>}
                        <span className="text-faint font-mono">{s.wins}승 {s.losses}패</span>
                        <span className={`font-mono ${s.game_diff > 0 ? 'text-accent' : s.game_diff < 0 ? 'text-live' : 'text-faint'}`}>
                          {s.game_diff > 0 ? '+' : ''}{s.game_diff}
                        </span>
                      </div>
                    ))}

                    {/* 액션 버튼 */}
                    <div className="flex gap-1.5 mt-2">
                      {(hasTie || leagueTieEditable) && (
                        <button
                          onClick={() => openRankModal(g)}
                          className={`flex-1 py-1.5 rounded-lg text-xs font-bold ${hasTie ? 'bg-wait text-white hover:bg-wait' : 'bg-white border border-wait/30 text-wait'}`}
                        >
                          {hasTie ? '✏️ 순위 직접 지정' : '✏️ 동률 순위 수정'}
                        </button>
                      )}
                      {allRanked && !isLeague && (
                        <button
                          onClick={() => fillSlots(g.id, g.label)}
                          disabled={fillingGroup === g.id}
                          className="flex-1 py-1.5 rounded-lg text-xs font-bold bg-accent text-white hover:bg-ink2 disabled:opacity-50"
                        >
                          {fillingGroup === g.id ? '처리 중...' : '🏆 본선 슬롯 채우기'}
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {/* 팀 목록 */}
                <div className="p-3">
                  {g.members.map((m, i) => (
                    <div key={m.id} className={`flex items-center gap-2 py-1.5 px-2 rounded-lg mb-1 last:mb-0 ${
                      m.checked_in ? 'bg-soft2 border border-accent/30' : 'border border-transparent'
                    }`}>
                      {m.checked_in ? (
                        <span className="w-5 h-5 rounded-full bg-accent flex items-center justify-center text-[10px] text-white font-bold flex-shrink-0">✓</span>
                      ) : (
                        <span className="w-5 h-5 rounded-full bg-soft2 flex items-center justify-center text-xs font-bold text-faint flex-shrink-0">{i + 1}</span>
                      )}
                      <span className={`text-sm font-medium flex-1 ${m.checked_in ? 'text-accent' : 'text-body'}`}>
                        {m.team_name}
                      </span>
                      <div className="flex items-center gap-1 flex-shrink-0">
                        {m.seed > 0 && (
                          <span className="text-xs px-1.5 py-0.5 rounded bg-waitSoft text-wait">시드 {m.seed}</span>
                        )}
                        {m.checked_in && m.checked_in_at ? (
                          <span className="text-xs text-accent font-mono">{formatTime(m.checked_in_at)}</span>
                        ) : !m.checked_in ? (
                          <span className="text-xs text-faint">미확인</span>
                        ) : null}
                      </div>
                    </div>
                  ))}
                </div>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {/* 수동 순위 지정 모달 */}
      {rankModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4"
          onClick={() => setRankModal(null)}>
          <div className="bg-white rounded-2xl w-full max-w-sm p-6" onClick={e => e.stopPropagation()}>
            <h3 className="font-bold text-lg mb-1">✏️ 순위 직접 지정</h3>
            <p className="text-xs text-faint mb-4">
              {rankModal.groupLabel} · {rankModal.positions ? '승수·승자승·게임득실까지 동률' : '승수/게임득실 동률'} — 직접 순위를 지정해주세요
            </p>

            <div className="space-y-2 mb-6">
              {rankModal.teams.map(s => (
                <div key={s.team_id} className="flex items-center gap-3 p-3 bg-soft rounded-xl">
                  <div className="flex-1 min-w-0">
                    <div className="text-sm font-medium text-body truncate">{s.team_name}</div>
                    <div className="text-xs text-faint mt-0.5">
                      {s.wins}승 {s.losses}패 · 득실 {s.game_diff > 0 ? '+' : ''}{s.game_diff}
                    </div>
                  </div>
                  <select
                    value={manualRanks[s.team_id] || ''}
                    onChange={e => setManualRanks(prev => ({ ...prev, [s.team_id]: Number(e.target.value) }))}
                    className="border-2 border-wait/30 rounded-lg px-2 py-1.5 text-sm font-bold w-16 text-center focus:border-wait focus:outline-none"
                  >
                    <option value="">-</option>
                    {(rankModal.positions
                      // 풀리그: 같은 동률 덩어리 자리 안에서만 (예: 2·3위 동률 → 2위/3위)
                      ? Array.from({ length: (s as any).tieSize || 1 }, (_, k) => ((s as any).tieStart ?? 1) + k)
                      : rankModal.teams.map((_, i) => i + 1)
                    ).map(p => (
                      <option key={p} value={p}>{p}위</option>
                    ))}
                  </select>
                </div>
              ))}
            </div>

            {/* 중복 경고 */}
            {(() => {
              const vals = Object.values(manualRanks).filter(Boolean)
              const hasDup = new Set(vals).size !== vals.length
              return hasDup ? (
                <p className="text-xs text-live mb-3 text-center">⚠️ 중복된 순위가 있습니다</p>
              ) : null
            })()}

            <div className="flex gap-2">
              <button onClick={() => setRankModal(null)}
                className="flex-1 py-2.5 rounded-xl border border-line text-sm text-sub">
                취소
              </button>
              <button
                onClick={saveManualRanks}
                disabled={savingRank || Object.values(manualRanks).some(v => !v) ||
                  new Set(Object.values(manualRanks)).size !== rankModal.teams.length}
                className="flex-1 py-2.5 rounded-xl bg-wait text-white font-bold text-sm hover:bg-wait disabled:opacity-50"
              >
                {savingRank ? '처리 중...' : rankModal.positions ? '순위 확정' : '순위 확정 + 본선 진출'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
