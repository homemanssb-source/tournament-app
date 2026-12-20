// ============================================================
// src/app/dashboard/teams/clubs/page.tsx
// ✅ PIN 인라인 편집 추가 (시드 편집과 동일한 UX)
// ✅ 시드 편집 유지
// ✅ 부서 탭 필터 유지
// ============================================================
'use client';

import { useState, useEffect, useCallback } from 'react';
import { supabase } from '@/lib/supabase';
import { useEventId, useDivisions, DivisionTabs } from '@/components/useDashboard';
import {
  fetchClubs, fetchClubMembers, updateClub, deleteClub,
  addClubMember, addClubMembersBatch, deleteClubMember, fetchEventTeamConfig,
  setCaptain,
} from '@/lib/team-api';
import { generatePin, getGenderLabel } from '@/lib/team-utils';
import type { Club, ClubMember, EventTeamConfig } from '@/types/team';
import ClubOpsDialog from '@/components/ClubOpsDialog';

export default function ClubsPage() {
  const eventId = useEventId();
  const { divisions, selected, setSelected, loading: divLoading } = useDivisions(eventId);
  // 부서별 공오더 허용 (대전당 복식 1개를 비워 제출 → 상대 6:0 승) — 023
  const [emptyOrder, setEmptyOrder] = useState<Record<string, boolean>>({});
  const [emptyOrderSaving, setEmptyOrderSaving] = useState(false);
  useEffect(() => {
    setEmptyOrder(Object.fromEntries(divisions.map((d: any) => [d.id, !!d.allow_empty_order])));
  }, [divisions]);

  async function toggleEmptyOrder(divId: string, value: boolean) {
    setEmptyOrderSaving(true);
    const { error } = await supabase.from('divisions').update({ allow_empty_order: value }).eq('id', divId);
    setEmptyOrderSaving(false);
    if (error) { alert('공오더 설정 저장 실패: ' + error.message); return; }
    setEmptyOrder(prev => ({ ...prev, [divId]: value }));
  }

  const [clubs, setClubs]               = useState<Club[]>([]);
  const [config, setConfig]             = useState<EventTeamConfig | null>(null);
  const [selectedClub, setSelectedClub] = useState<Club | null>(null);
  const [members, setMembers]           = useState<ClubMember[]>([]);
  const [loading, setLoading]           = useState(true);

  // ── 클럽 추가 폼 ──
  const [newName, setNewName]       = useState('');
  const [newCaptain, setNewCaptain] = useState('');
  const [newPin, setNewPin]         = useState('');
  const [newSeed, setNewSeed]       = useState('');

  // ── 선수 추가 폼 ──
  const [memberName, setMemberName]     = useState('');
  const [memberGender, setMemberGender] = useState<'M' | 'F'>('M');
  const [memberGrade, setMemberGrade]   = useState('');
  const [csvMode, setCsvMode]           = useState(false);
  const [csvText, setCsvText]           = useState('');

  // ── 인라인 편집 상태 ──
  const [editingPin, setEditingPin]   = useState<string | null>(null);  // club.id
  const [pinInput, setPinInput]       = useState('');
  const [editingSeed, setEditingSeed] = useState<string | null>(null);  // club.id
  const [seedInput, setSeedInput]     = useState('');
  const [saving, setSaving]           = useState(false);

  // ── 불참 처리 · 조 이동 (049) ──
  const [groups, setGroups]       = useState<{ id: string; label: string }[]>([]);
  const [clubGroup, setClubGroup] = useState<Record<string, string | null>>({});   // club.id → 조 id (풀리그는 null)
  const [opsClub, setOpsClub]     = useState<{ mode: 'withdraw' | 'move'; club: Club } | null>(null);

  // ── 데이터 로드 ──
  const loadClubs = useCallback(async () => {
    if (!eventId || !selected) return;
    setLoading(true);
    try {
      const [data, cfg] = await Promise.all([
        fetchClubs(eventId, selected),
        fetchEventTeamConfig(eventId),
      ]);
      // 주장 PIN 은 club_pins 에 보관 (익명 조회 불가) — 로그인 운영자만 읽어서 합친다
      const { data: pins } = data.length
        ? await supabase.from('club_pins').select('club_id, captain_pin').in('club_id', data.map(c => c.id))
        : { data: [] as { club_id: string; captain_pin: string | null }[] };
      const pinMap = new Map((pins || []).map(p => [p.club_id, p.captain_pin]));
      setClubs(data.map(c => ({ ...c, captain_pin: pinMap.get(c.id) ?? c.captain_pin ?? null })));
      setConfig(cfg);
      // 조 · 클럽별 소속 조 (조 이동 · 표시용)
      const [{ data: gs }, { data: st }] = await Promise.all([
        supabase.from('groups').select('id, group_label, group_num').eq('event_id', eventId).eq('division_id', selected).order('group_num'),
        data.length ? supabase.from('team_standings').select('club_id, group_id').in('club_id', data.map(c => c.id))
          : Promise.resolve({ data: [] as { club_id: string; group_id: string | null }[] }),
      ]);
      setGroups((gs || []).map((g: any) => ({ id: g.id, label: g.group_label })));
      setClubGroup(Object.fromEntries((st || []).map((s: any) => [s.club_id, s.group_id])));
    } finally {
      setLoading(false);
    }
  }, [eventId, selected]);

  useEffect(() => { loadClubs(); }, [loadClubs]);

  async function loadMembers(club: Club) {
    setSelectedClub(club);
    const data = await fetchClubMembers(club.id);
    setMembers(data);
  }

  // ── 클럽 추가 ──
  async function handleAddClub() {
    if (!newName.trim()) return alert('클럽명을 입력해주세요');
    if (!selected) return alert('부서를 먼저 선택해주세요');
    try {
      const { error } = await supabase.from('clubs').insert({
        event_id: eventId,
        division_id: selected,
        name: newName.trim(),
        captain_name: newCaptain.trim() || null,
        captain_pin: newPin.trim() || generatePin(),
        seed_number: newSeed ? Number(newSeed) : null,
      });
      if (error) throw error;
      setNewName(''); setNewCaptain(''); setNewPin(''); setNewSeed('');
      await loadClubs();
    } catch (err: any) {
      alert(err.message || '클럽 추가 실패');
    }
  }

  // ── 클럽 삭제 ──
  async function handleDeleteClub(clubId: string) {
    if (!confirm('이 클럽과 소속 선수를 모두 삭제합니다. 계속하시겠습니까?')) return;
    await deleteClub(clubId);
    if (selectedClub?.id === clubId) { setSelectedClub(null); setMembers([]); }
    await loadClubs();
  }

  // ── 불참 취소 (대전이 없는 클럽만 — DB 함수가 확인) ──
  async function cancelWithdraw(club: Club) {
    if (!confirm(`${club.name}의 불참 표시를 지울까요?\n조에는 [조 이동]으로 다시 넣어야 합니다.`)) return;
    const { error } = await supabase.rpc('rpc_club_withdraw_cancel', { p_club_id: club.id });
    if (error) { alert(/could not find the function|schema cache/i.test(error.message) ? 'DB에 클럽 불참 기능이 아직 적용되지 않았습니다. (049)' : error.message); return; }
    await loadClubs();
  }

  // ── PIN 저장 ──
  async function handlePinSave(clubId: string) {
    const pin = pinInput.trim();
    if (pin && !/^\d{6}$/.test(pin)) {
      alert('PIN은 숫자 6자리여야 합니다.');
      return;
    }
    setSaving(true);
    try {
      const finalPin = pin || generatePin();
      await updateClub(clubId, { captain_pin: finalPin });
      // 현재 선택된 클럽이면 로컬 상태도 업데이트
      if (selectedClub?.id === clubId) {
        setSelectedClub(prev => prev ? { ...prev, captain_pin: finalPin } : prev);
      }
      setEditingPin(null);
      await loadClubs();
    } catch (err: any) {
      alert(err.message || 'PIN 변경 실패');
    } finally {
      setSaving(false);
    }
  }

  // ── 시드 저장 ──
  async function handleSeedSave(clubId: string) {
    const val = seedInput.trim() === '' ? null : Number(seedInput);
    setSaving(true);
    try {
      await updateClub(clubId, { seed_number: val });
      setEditingSeed(null);
      await loadClubs();
    } finally {
      setSaving(false);
    }
  }

  // ── 선수 추가 ──
  async function handleAddMember() {
    if (!selectedClub || !memberName.trim()) return alert('선수 이름을 입력해주세요');
    if (config?.team_member_limit && members.length >= config.team_member_limit) {
      return alert(`선수 제한(${config.team_member_limit}명)을 초과했습니다.`);
    }
    await addClubMember(selectedClub.id, memberName.trim(), memberGender, memberGrade.trim() || undefined);
    setMemberName(''); setMemberGrade('');
    await loadMembers(selectedClub);
  }

  // ── CSV 일괄 추가 ──
  async function handleCsvImport() {
    if (!selectedClub) return;
    const lines = csvText.trim().split('\n').filter(Boolean);
    const parsed = lines.map((line, idx) => {
      const parts = line.split(',').map(s => s.trim());
      return {
        name: parts[0] || '',
        gender: (parts[1]?.toUpperCase() === 'F' ? 'F' : 'M') as 'M' | 'F',
        grade: parts[2] || undefined,
        member_order: idx + 1 + members.length,
      };
    }).filter(m => m.name);

    if (!parsed.length) return alert('유효한 데이터가 없습니다.');
    if (config?.team_member_limit && members.length + parsed.length > config.team_member_limit) {
      return alert(`선수 제한(${config.team_member_limit}명) 초과`);
    }
    await addClubMembersBatch(selectedClub.id, parsed);
    setCsvText(''); setCsvMode(false);
    await loadMembers(selectedClub);
  }

  // ── 선수 삭제 ──
  async function handleDeleteMember(memberId: string) {
    await deleteClubMember(memberId);
    if (selectedClub) await loadMembers(selectedClub);
  }

  // ── 주장 설정 (원자적 처리) ──
  async function handleSetCaptain(member: ClubMember) {
    if (!selectedClub) return;
    const res = await setCaptain(selectedClub.id, member.id);
    if (!res.success) {
      alert(res.error || '주장 지정 실패');
      return;
    }
    // captain_name도 동기화 (기존 동작 유지)
    await supabase.from('clubs').update({ captain_name: member.name }).eq('id', selectedClub.id);
    await loadMembers(selectedClub);
    await loadClubs();
  }

  if (!eventId) return <div className="p-8 text-center text-sub">대시보드 홈에서 대회를 선택해주세요.</div>;
  if (divLoading) return <div className="p-8 text-center text-sub">불러오는 중...</div>;

  return (
    <div className="max-w-6xl mx-auto p-6 space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold">🏅 클럽·시드 관리</h1>
        <span className="text-sm text-sub">
          {clubs.length}팀 등록
          {config?.team_member_limit ? ` · 선수 제한: ${config.team_member_limit}명` : ''}
        </span>
      </div>

      {/* 앱A 연동과의 관계 안내 — 클럽·선수 등록은 보통 연동으로 */}
      <div className="bg-soft2 border border-line rounded-lg p-3 text-sm text-ink space-y-1">
        <p>💡 클럽·선수 등록은 보통 <a href="/dashboard/sync" className="underline font-medium">앱A 연동</a>으로 가져옵니다.
          <b> 시드</b>와 <b>빈 오더 허용</b>은 여기서만 정할 수 있습니다.</p>
        <p className="text-xs text-ink">
          다시 연동하면 클럽 이름·주장·주장 PIN·선수 명단이 앱A 기준으로 맞춰집니다 — 여기서 고친 PIN이나 앱A에 없는 선수는 되돌아가거나 빠질 수 있어요(이미 경기에 나온 선수는 유지). 여기서 직접 추가한 클럽은 지워지지 않습니다.
        </p>
      </div>

      {/* 부서 탭 */}
      <DivisionTabs divisions={divisions} selected={selected} onSelect={(id) => {
        setSelected(id);
        setSelectedClub(null);
        setMembers([]);
        setEditingPin(null);
        setEditingSeed(null);
      }} />

      {selected && (
        <label className="flex items-center gap-2 text-sm bg-waitSoft border border-wait/30 rounded-lg px-4 py-2.5 w-fit">
          <input type="checkbox" checked={!!emptyOrder[selected]} disabled={emptyOrderSaving}
            onChange={e => toggleEmptyOrder(selected, e.target.checked)} />
          <span className="font-medium text-wait">
            {divisions.find(d => d.id === selected)?.name} 공오더 허용
          </span>
          <span className="text-xs text-wait">대전당 복식 1개를 비워 제출 가능 → 그 복식은 상대 6:0 승 (양 팀이 같은 복식을 비우면 승자 없음)</span>
        </label>
      )}

      {loading ? (
        <div className="p-8 text-center text-sub">불러오는 중...</div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">

          {/* ── 왼쪽: 클럽 목록 ── */}
          <div className="space-y-4">

            {/* 새 클럽 추가 폼 */}
            <div className="bg-white rounded-lg border p-4 space-y-3">
              <h3 className="font-semibold text-sm text-sub">➕ 새 클럽 추가</h3>
              <div className="grid grid-cols-2 gap-2">
                <input
                  placeholder="클럽명 *"
                  value={newName}
                  onChange={e => setNewName(e.target.value)}
                  onKeyDown={e => e.key === 'Enter' && handleAddClub()}
                  className="border rounded px-3 py-2 text-sm col-span-2"
                />
                <input
                  placeholder="주장 이름"
                  value={newCaptain}
                  onChange={e => setNewCaptain(e.target.value)}
                  className="border rounded px-3 py-2 text-sm"
                />
                <input
                  placeholder="PIN 6자리 (없으면 자동)"
                  value={newPin}
                  onChange={e => setNewPin(e.target.value.replace(/\D/g, ''))}
                  maxLength={6}
                  className="border rounded px-3 py-2 text-sm font-mono"
                />
                <input
                  placeholder="시드 번호 (선택)"
                  value={newSeed}
                  onChange={e => setNewSeed(e.target.value)}
                  type="number"
                  min={1}
                  className="border rounded px-3 py-2 text-sm"
                />
                <button
                  onClick={handleAddClub}
                  className="bg-ink text-white rounded px-4 py-2 text-sm hover:bg-ink2"
                >
                  추가
                </button>
              </div>
            </div>

            {/* 클럽 목록 */}
            {clubs.length === 0 ? (
              <div className="text-center text-faint py-8">
                {selected ? '이 부서에 등록된 클럽이 없습니다.' : '부서를 선택해주세요.'}
              </div>
            ) : (
              <div className="space-y-2">
                {clubs.map(club => (
                  <div
                    key={club.id}
                    onClick={() => {
                      if (editingPin === club.id || editingSeed === club.id) return;
                      loadMembers(club);
                    }}
                    className={`rounded-lg border p-4 cursor-pointer transition hover:border-line ${club.withdrawn_at ? 'bg-soft' : 'bg-white'} ${
                      selectedClub?.id === club.id ? 'border-ink2 ring-2 ring-soft2' : ''
                    }`}
                  >
                    {/* 클럽명 + 시드 + 삭제 */}
                    <div className="flex items-center justify-between mb-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className={`font-semibold truncate ${club.withdrawn_at ? 'text-faint line-through' : ''}`}>{club.name}</span>
                        {club.withdrawn_at && (
                          <span className="text-xs bg-liveSoft text-live font-semibold px-2 py-0.5 rounded flex-shrink-0">불참</span>
                        )}
                        {!club.withdrawn_at && clubGroup[club.id] && groups.find(g => g.id === clubGroup[club.id]) && (
                          <span className="text-xs bg-soft2 text-sub px-2 py-0.5 rounded flex-shrink-0">{groups.find(g => g.id === clubGroup[club.id])!.label}</span>
                        )}
                        {club.seed_number && (
                          <span className="text-xs bg-waitSoft text-wait px-2 py-0.5 rounded flex-shrink-0">
                            {club.seed_number}시드
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 flex-shrink-0 ml-2">
                        {club.withdrawn_at ? (
                          <button onClick={e => { e.stopPropagation(); cancelWithdraw(club); }}
                            className="text-xs border border-line text-sub px-2 py-1 rounded">불참 취소</button>
                        ) : (
                          <>
                            {groups.length > 0 && groups.some(g => g.id !== clubGroup[club.id]) && (
                              <button onClick={e => { e.stopPropagation(); setOpsClub({ mode: 'move', club }); }}
                                className="text-xs border border-line text-body px-2 py-1 rounded">조 이동</button>
                            )}
                            <button onClick={e => { e.stopPropagation(); setOpsClub({ mode: 'withdraw', club }); }}
                              className="text-xs border border-live text-live font-semibold px-2 py-1 rounded">불참</button>
                          </>
                        )}
                        <button
                          onClick={e => { e.stopPropagation(); handleDeleteClub(club.id); }}
                          className="text-xs text-faint hover:text-live px-1"
                        >
                          삭제
                        </button>
                      </div>
                    </div>

                    {/* 주장 행 */}
                    <div className="text-sm text-sub mb-2">
                      주장: {club.captain_name || '-'}
                    </div>

                    {/* PIN + 시드 인라인 편집 행 */}
                    <div className="flex items-center gap-2 flex-wrap" onClick={e => e.stopPropagation()}>

                      {/* PIN 편집 */}
                      {editingPin === club.id ? (
                        <div className="flex items-center gap-1">
                          <input
                            type="text"
                            value={pinInput}
                            onChange={e => setPinInput(e.target.value.replace(/\D/g, ''))}
                            placeholder="6자리"
                            maxLength={6}
                            autoFocus
                            className="border rounded px-2 py-1 w-24 text-xs font-mono"
                            onKeyDown={e => {
                              if (e.key === 'Enter') handlePinSave(club.id);
                              if (e.key === 'Escape') setEditingPin(null);
                            }}
                          />
                          <button
                            onClick={() => handlePinSave(club.id)}
                            disabled={saving}
                            className="text-xs text-ink hover:text-ink px-1.5 py-1 rounded hover:bg-soft2 disabled:opacity-50"
                          >✓</button>
                          <button
                            onClick={() => setEditingPin(null)}
                            className="text-xs text-faint hover:text-sub px-1.5 py-1 rounded hover:bg-soft"
                          >✕</button>
                          <span className="text-xs text-faint">빈칸=자동생성</span>
                        </div>
                      ) : (
                        <button
                          onClick={() => {
                            setEditingSeed(null);
                            setEditingPin(club.id);
                            setPinInput(club.captain_pin || '');
                          }}
                          className="text-xs font-mono bg-soft2 hover:bg-soft2 hover:text-ink text-sub px-2 py-1 rounded transition"
                        >
                          PIN: {club.captain_pin || '없음'} ✏️
                        </button>
                      )}

                      {/* 시드 편집 */}
                      {editingSeed === club.id ? (
                        <div className="flex items-center gap-1">
                          <input
                            type="number"
                            min={1}
                            value={seedInput}
                            onChange={e => setSeedInput(e.target.value)}
                            placeholder="시드"
                            autoFocus
                            className="border rounded px-2 py-1 w-16 text-xs"
                            onKeyDown={e => {
                              if (e.key === 'Enter') handleSeedSave(club.id);
                              if (e.key === 'Escape') setEditingSeed(null);
                            }}
                          />
                          <button
                            onClick={() => handleSeedSave(club.id)}
                            disabled={saving}
                            className="text-xs text-ink hover:text-ink px-1.5 py-1 rounded hover:bg-soft2 disabled:opacity-50"
                          >✓</button>
                          <button
                            onClick={() => setEditingSeed(null)}
                            className="text-xs text-faint hover:text-sub px-1.5 py-1 rounded hover:bg-soft"
                          >✕</button>
                          <span className="text-xs text-faint">빈칸=삭제</span>
                        </div>
                      ) : (
                        <button
                          onClick={() => {
                            setEditingPin(null);
                            setEditingSeed(club.id);
                            setSeedInput(String(club.seed_number || ''));
                          }}
                          className="text-xs text-faint hover:text-ink px-2 py-1 rounded hover:bg-soft2 transition"
                        >
                          시드 ✏️
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* ── 오른쪽: 선수 명단 ── */}
          <div className="space-y-4">
            {selectedClub ? (
              <div className="bg-white rounded-lg border p-4">
                {/* 선수 명단 헤더 */}
                <div className="flex items-center justify-between mb-3">
                  <div>
                    <h3 className="font-semibold">
                      {selectedClub.name} 선수 명단
                    </h3>
                    <p className="text-xs text-faint mt-0.5">
                      {members.length}명
                      {config?.team_member_limit ? ` / ${config.team_member_limit}명` : ''}
                      {selectedClub.captain_pin && (
                        <span className="ml-2 font-mono bg-waitSoft text-wait px-1.5 py-0.5 rounded">
                          PIN: {selectedClub.captain_pin}
                        </span>
                      )}
                    </p>
                  </div>
                  <button
                    onClick={() => setCsvMode(!csvMode)}
                    className="text-xs text-ink hover:underline"
                  >
                    {csvMode ? '개별 입력' : 'CSV 일괄입력'}
                  </button>
                </div>

                {/* 선수 추가 - 개별 */}
                {!csvMode && (
                  <div className="flex gap-2 mb-3">
                    <input
                      placeholder="이름 *"
                      value={memberName}
                      onChange={e => setMemberName(e.target.value)}
                      onKeyDown={e => e.key === 'Enter' && handleAddMember()}
                      className="border rounded px-3 py-2 text-sm flex-1"
                    />
                    <select
                      value={memberGender}
                      onChange={e => setMemberGender(e.target.value as 'M' | 'F')}
                      className="border rounded px-2 py-2 text-sm w-16"
                    >
                      <option value="M">남</option>
                      <option value="F">여</option>
                    </select>
                    <input
                      placeholder="등급"
                      value={memberGrade}
                      onChange={e => setMemberGrade(e.target.value)}
                      className="border rounded px-3 py-2 text-sm w-20"
                    />
                    <button
                      onClick={handleAddMember}
                      className="bg-ink text-white rounded px-4 py-2 text-sm hover:bg-ink2"
                    >
                      추가
                    </button>
                  </div>
                )}

                {/* 선수 추가 - CSV */}
                {csvMode && (
                  <div className="space-y-2 mb-3">
                    <p className="text-xs text-sub">형식: 이름,성별(M/F),등급 (한 줄에 한 명)</p>
                    <textarea
                      value={csvText}
                      onChange={e => setCsvText(e.target.value)}
                      placeholder={`김민준,M,A급\n이서연,F,B급\n박지훈,M,A급`}
                      className="w-full border rounded px-3 py-2 text-sm h-32 font-mono"
                    />
                    <button
                      onClick={handleCsvImport}
                      className="bg-accent text-white rounded px-4 py-2 text-sm hover:bg-ink2"
                    >
                      일괄 추가
                    </button>
                  </div>
                )}

                {/* 선수 목록 */}
                {members.length === 0 ? (
                  <div className="text-center text-faint py-6 text-sm">선수가 없습니다.</div>
                ) : (
                  <div className="divide-y">
                    {members.map((m, idx) => (
                      <div key={m.id} className="flex items-center justify-between py-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="text-xs text-faint w-5 text-right flex-shrink-0">{idx + 1}</span>
                          <span className="font-medium text-sm truncate">{m.name}</span>
                          <span className="text-xs text-sub flex-shrink-0">{getGenderLabel(m.gender)}</span>
                          {m.grade && (
                            <span className="text-xs bg-soft2 text-sub px-1.5 py-0.5 rounded flex-shrink-0">{m.grade}</span>
                          )}
                          {m.is_captain && (
                            <span className="text-xs bg-soft2 text-ink px-1.5 py-0.5 rounded flex-shrink-0">주장</span>
                          )}
                        </div>
                        <div className="flex items-center gap-2 flex-shrink-0">
                          {!m.is_captain && (
                            <button
                              onClick={() => handleSetCaptain(m)}
                              className="text-xs text-ink hover:text-ink"
                            >
                              주장 지정
                            </button>
                          )}
                          <button
                            onClick={() => handleDeleteMember(m.id)}
                            className="text-xs text-live hover:text-live"
                          >
                            삭제
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div className="bg-soft rounded-lg border border-dashed p-8 text-center text-faint">
                왼쪽에서 클럽을 선택하면 선수 명단을 관리할 수 있습니다.
              </div>
            )}
          </div>

        </div>
      )}

      {opsClub && (
        <ClubOpsDialog
          mode={opsClub.mode}
          club={{ id: opsClub.club.id, name: opsClub.club.name, group_id: clubGroup[opsClub.club.id] ?? null }}
          groups={groups}
          onClose={() => setOpsClub(null)}
          onDone={async (m) => { setOpsClub(null); await loadClubs(); alert(m); }}
        />
      )}
    </div>
  );
}