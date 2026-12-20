// ============================================================
// 주장 통합 페이지: 라인업 봉인 제출 + 점수 입력
// src/app/lineup/[tie_id]/page.tsx
//
// - PIN 자동 인증 (sessionStorage)
// - submitted 상태에서 5초 폴링 → 상대 제출 시 자동 revealed
// - 점수: 이긴 팀 선택 → 점수 → 확정 (1회, 수정불가)
// ★ 수정: events.team_match_type 읽어서 경기방식 표시
// ============================================================
'use client';

import { useState, useEffect, useRef } from 'react';
import { useParams } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import { notifyIfTieFinished } from '@/lib/tie-finished-notify';
import Icon from '@/components/Icon';
import { fetchClubMembers, fetchAllLineupsForTie, submitLineup, fetchRubbers } from '@/lib/team-api';
import { getGenderLabel, formatSetScore, getMatchTypeShort } from '@/lib/team-utils';
import type { Tie, Club, ClubMember, TeamLineup, LineupEntry, TieRubber } from '@/types/team';
import PinSubscribeButton from '@/components/PinSubscribeButton'
import Link from 'next/link';

type Step = 'pin' | 'edit' | 'submitted' | 'revealed';

// 서버(rpc_captain_tie)가 확인한 주장 정보 — PIN 비교는 서버에서만 (PIN 은 외부에서 조회 불가)
// both_sides: 같은 클럽 A·B 팀끼리 붙어 PIN 이 양쪽 다 맞음 → 주장이 어느 팀으로 입력할지 고름 (041)
type CaptainCheck = { success: boolean; error?: string; side?: 'a' | 'b'; both_sides?: boolean; my_lineups?: { rubber_number: number; player1_id: string; player2_id: string }[] };

async function verifyCaptain(tieId: string, pin: string, side?: 'a' | 'b' | null): Promise<CaptainCheck> {
  const { data, error } = await supabase.rpc('rpc_captain_tie', { p_tie_id: tieId, p_pin: pin, p_side: side ?? null });
  if (error) return { success: false, error: error.message };
  return data as CaptainCheck;
}

export default function LineupPage() {
  const params = useParams();
  const tieId = params.tie_id as string;

  const [tie, setTie] = useState<Tie | null>(null);
  const [clubA, setClubA] = useState<Club | null>(null);
  const [clubB, setClubB] = useState<Club | null>(null);
  const [step, setStep] = useState<Step>('pin');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [pinInput, setPinInput] = useState('');
  const [myClub, setMyClub] = useState<Club | null>(null);
  const [opponentClub, setOpponentClub] = useState<Club | null>(null);
  const [members, setMembers] = useState<ClubMember[]>([]);
  // empty = 공오더(이 복식 비움 — 허용 부서만, 대전당 1개)
  const [lineups, setLineups] = useState<{ player1_id: string; player2_id: string; empty?: boolean }[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [revealedLineups, setRevealedLineups] = useState<TeamLineup[]>([]);
  const [allMembers, setAllMembers] = useState<Record<string, ClubMember>>({});
  const [rubbers, setRubbers] = useState<TieRubber[]>([]);
  const [scoringRubber, setScoringRubber] = useState<string | null>(null);
  const [selectedWinner, setSelectedWinner] = useState<'a' | 'b' | null>(null);
  const [set1a, setSet1a] = useState('');
  const [set1b, setSet1b] = useState('');
  const [set2a, setSet2a] = useState('');
  const [set2b, setSet2b] = useState('');
  const [set3a, setSet3a] = useState('');
  const [set3b, setSet3b] = useState('');
  const [scoreSaving, setScoreSaving] = useState(false);
  const [scoreError, setScoreError] = useState('');
  const [setsPerRubber, setSetsPerRubber] = useState(1);
  // ★ 신규: 경기방식 표시용
  const [teamMatchType, setTeamMatchType] = useState<string | null>(null);
  const [allowEmptyOrder, setAllowEmptyOrder] = useState(false);
  const pollingRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const clubARef = useRef<Club | null>(null);
  const clubBRef = useRef<Club | null>(null);
  const [bothSides, setBothSides] = useState(false);     // 같은 PIN 으로 양 팀 다 입력 가능
  const [sideChoice, setSideChoice] = useState(false);   // 팀 고르기 화면
  const sideKey = `captain_side_${tieId}`;
  const readSide = (): 'a' | 'b' | null => { const s = sessionStorage.getItem(sideKey); return s === 'a' || s === 'b' ? s : null; };

  useEffect(() => {
    (async () => {
      const { data: t } = await supabase.from('ties').select('*').eq('id', tieId).single();
      if (!t) { setError('대전을 찾을 수 없습니다.'); setLoading(false); return; }
      setTie(t);
      if (!t.club_a_id || !t.club_b_id) {
        setError('아직 상대팀이 확정되지 않은 경기입니다. (TBD 슬롯)');
        setLoading(false);
        return;
      }
      const { data: ca } = await supabase.from('clubs').select('*').eq('id', t.club_a_id).maybeSingle();
      const { data: cb } = await supabase.from('clubs').select('*').eq('id', t.club_b_id).maybeSingle();
      setClubA(ca); setClubB(cb);
      clubARef.current = ca; clubBRef.current = cb;
      // ★ 수정: team_match_type도 함께 조회
      const { data: ev } = await supabase.from('events')
        .select('team_sets_per_rubber, team_match_type')
        .eq('id', t.event_id).maybeSingle();
      setSetsPerRubber(ev?.team_sets_per_rubber || 1);
      // 부서마다 3/5복식이 다를 수 있으므로 대전의 복식 수 기준
      setTeamMatchType(t.rubber_count === 5 ? '5_doubles' : t.rubber_count === 3 ? '3_doubles' : ev?.team_match_type || null);
      // 공오더 허용은 부서 설정 (선수 중복은 항상 금지 — 서버에서도 검사)
      if (t.division_id) {
        const { data: dv } = await supabase.from('divisions').select('allow_empty_order').eq('id', t.division_id).maybeSingle();
        setAllowEmptyOrder(!!dv?.allow_empty_order);
      }
      // ✅ lineup_revealed OR 경기 진행중/완료 → 바로 revealed 단계
      const savedPin = readSavedPin();
      if (t.lineup_revealed || (t.club_a_lineup_submitted && t.club_b_lineup_submitted)) {
        setStep('revealed');
        await loadRevealedData(tieId, ca, cb);
        await loadRubbers(tieId);
        // 점수 입력용: 저장된 PIN 이 이 대전 주장 것이면 조용히 복원
        if (savedPin && ca && cb) {
          const res = await verifyCaptain(tieId, savedPin, readSide());
          if (res.success) { setPinInput(savedPin); setBothSides(!!res.both_sides); setMyClub(res.side === 'a' ? ca : cb); setOpponentClub(res.side === 'a' ? cb : ca); }
        }
        setLoading(false); return;
      }
      if (savedPin && ca && cb) {
        const ok = await tryAutoLogin(savedPin, ca, cb, t);
        if (ok) {
          // ✅ 자동 인증 성공 → tie별 키에도 저장해 다음 폴링/새로고침 시 빠르게 복원
          sessionStorage.setItem(`captain_pin_${tieId}`, savedPin);
          setLoading(false); return;
        }
      }
      setLoading(false);
    })();
    return () => { if (pollingRef.current) clearInterval(pollingRef.current); };
  }, [tieId]);

  // ✅ tie별 키 → 일반 키 → localStorage 순으로 폴백 (12시간 유효)
  function readSavedPin(): string | null {
    let savedPin: string | null = sessionStorage.getItem(`captain_pin_${tieId}`);
    if (!savedPin) savedPin = sessionStorage.getItem('captain_pin');
    if (!savedPin) {
      try {
        const lsRaw = localStorage.getItem('captain_pin_session');
        if (lsRaw) {
          const parsed = JSON.parse(lsRaw);
          if (parsed._savedAt && Date.now() - parsed._savedAt < 12 * 60 * 60 * 1000) {
            savedPin = parsed.pin;
          } else {
            localStorage.removeItem('captain_pin_session');
          }
        }
      } catch {}
    }
    return savedPin;
  }

  // 폴링: submitted 상태에서 5초마다 체크
  useEffect(() => {
    if (pollingRef.current) clearInterval(pollingRef.current);
    if (step === 'submitted') {
      pollingRef.current = setInterval(async () => {
        if (document.visibilityState !== 'visible') return;   // 화면이 안 보이면 확인을 건너뛴다
        const { data: t } = await supabase.from('ties').select('*').eq('id', tieId).single();
        if (t && t.lineup_revealed) {
          if (pollingRef.current) clearInterval(pollingRef.current);
          setTie(t);
          setStep('revealed');
          await loadRevealedData(tieId, clubARef.current, clubBRef.current);
          await loadRubbers(tieId);
        }
      }, 5000);
    }
    return () => { if (pollingRef.current) clearInterval(pollingRef.current); };
  }, [step, tieId]);

  async function tryAutoLogin(savedPin: string, ca: Club, cb: Club, t: Tie): Promise<boolean> {
    const res = await verifyCaptain(tieId, savedPin, readSide());
    if (!res.success) return false;
    setBothSides(!!res.both_sides);
    if (res.both_sides && !readSide()) { setPinInput(savedPin); setSideChoice(true); setStep('pin'); return true; }
    setSideChoice(false);
    const club = res.side === 'a' ? ca : cb;
    const opponent = res.side === 'a' ? cb : ca;
    setPinInput(savedPin); setMyClub(club); setOpponentClub(opponent);
    const memberList = await fetchClubMembers(club.id); setMembers(memberList);
    const existing = res.my_lineups || [];
    if (existing.length > 0) {
      if (t.lineup_revealed || (t.club_a_lineup_submitted && t.club_b_lineup_submitted)) {
        setStep('revealed'); await loadRevealedData(tieId, ca, cb); await loadRubbers(tieId);
      } else {
        setLineups(Array.from({ length: t.rubber_count }, (_, i) => {
          const l = existing.find(e => e.rubber_number === i + 1);
          return { player1_id: l?.player1_id || '', player2_id: l?.player2_id || '', empty: !!l && !l.player1_id && !l.player2_id };
        }));
        setStep('submitted');
      }
    } else {
      setLineups(Array.from({ length: t.rubber_count }, () => ({ player1_id: '', player2_id: '' })));
      setStep('edit');
    }
    return true;
  }

  async function loadRevealedData(tid: string, ca: Club | null, cb: Club | null) {
    // revealed 단계 진입 조건(tie.lineup_revealed 또는 양팀 제출 완료)을 이미 통과했으므로
    // is_revealed 플래그를 무시하고 전체 라인업을 가져온다. (백엔드 트리거 누락 대응)
    const revealed = await fetchAllLineupsForTie(tid); setRevealedLineups(revealed);
    const mm: Record<string, ClubMember> = {};
    if (ca) { (await fetchClubMembers(ca.id)).forEach(m => { mm[m.id] = m; }); }
    if (cb) { (await fetchClubMembers(cb.id)).forEach(m => { mm[m.id] = m; }); }
    setAllMembers(mm);
  }
  async function loadRubbers(tid: string) { setRubbers(await fetchRubbers(tid)); }

  async function handlePinSubmit() {
    if (pinInput.length !== 6) { setError('PIN 6자리를 입력하세요.'); return; }
    setError('');
    if (!clubA || !clubB || !tie) return;
    const res = await verifyCaptain(tieId, pinInput, readSide());
    if (!res.success) { setError(res.error || 'PIN이 일치하지 않습니다.'); return; }
    savePin(pinInput);
    await tryAutoLogin(pinInput, clubA, clubB, tie);
  }

  function savePin(p: string) {
    sessionStorage.setItem(`captain_pin_${tieId}`, p);
    sessionStorage.setItem('captain_pin', p);
    try {
      localStorage.setItem('captain_pin_session', JSON.stringify({ pin: p, _savedAt: Date.now() }));
    } catch {}
  }

  // 같은 클럽 팀끼리 붙은 대전 — 고른 팀으로 다시 들어감 (오더 화면에서 다른 팀으로 바꾸기도 이걸로)
  async function pickSide(side: 'a' | 'b') {
    if (!clubA || !clubB) return;
    sessionStorage.setItem(sideKey, side);
    setError(''); setLoading(true);
    try {
      const { data: t } = await supabase.from('ties').select('*').eq('id', tieId).single();
      if (t) { setTie(t); await tryAutoLogin(pinInput, clubA, clubB, t); }
    } finally { setLoading(false); }
  }

  async function handleSubmit() {
    if (!tie || !myClub) return;
    const empties = lineups.filter(l => l.empty).length;
    if (empties > 0 && !allowEmptyOrder) { setError('이 부서는 공오더를 허용하지 않습니다.'); return; }
    if (empties > 1) { setError('공오더는 대전당 1개 복식까지만 가능합니다.'); return; }
    // 선수 중복 금지 (모든 부서): 한 선수는 한 대전에서 복식 1개에만
    const used = new Map<string, number>();
    for (let i = 0; i < lineups.length; i++) {
      if (lineups[i].empty) continue;
      if (!lineups[i].player1_id || !lineups[i].player2_id) { setError('복식 '+(i+1)+'의 선수를 모두 선택하세요.'); return; }
      if (lineups[i].player1_id === lineups[i].player2_id) { setError('복식 '+(i+1)+'에 같은 선수를 두 번 배정할 수 없습니다.'); return; }
      for (const pid of [lineups[i].player1_id, lineups[i].player2_id]) {
        if (used.has(pid)) { setError('선수 중복: 복식 '+used.get(pid)+'과 복식 '+(i+1)+'에 같은 선수가 있습니다. 한 선수는 복식 1개에만 출전합니다.'); return; }
        used.set(pid, i+1);
      }
    }
    setError(''); setSubmitting(true);
    try {
      const entries: LineupEntry[] = lineups.map((l, i) => ({ rubber_number: i+1, player1_id: l.empty ? '' : l.player1_id, player2_id: l.empty ? '' : l.player2_id }));
      const result = await submitLineup(tieId, myClub.id, pinInput, entries);
      if (!result.success) { setError(result.error || '제출 실패'); return; }
      if (result.revealed) { setStep('revealed'); await loadRevealedData(tieId, clubA, clubB); await loadRubbers(tieId); }
      else { setStep('submitted'); }
      const { data: ut } = await supabase.from('ties').select('*').eq('id', tieId).single();
      if (ut) setTie(ut);
    } catch (err: any) { setError(err.message || '제출 실패'); }
    finally { setSubmitting(false); }
  }

  // 공개 화면에서 점수를 넣으려는 주장 확인 (단계는 그대로)
  async function handleScorePin() {
    if (pinInput.length !== 6) { setScoreError('PIN 6자리를 입력하세요.'); return; }
    setScoreError('');
    const res = await verifyCaptain(tieId, pinInput, readSide());
    if (!res.success || !clubA || !clubB) { setScoreError(res.error || 'PIN이 일치하지 않습니다.'); return; }
    setBothSides(!!res.both_sides);
    setMyClub(res.side === 'a' ? clubA : clubB); setOpponentClub(res.side === 'a' ? clubB : clubA);
    savePin(pinInput);
  }

  function getMemberName(id: string): string { return allMembers[id]?.name || members.find(m => m.id === id)?.name || '-'; }

  function startScoring(rubber: TieRubber) {
    setScoringRubber(rubber.id); setScoreError('');
    // ✅ 기존 점수가 있으면 미리 채움 (수정 시 재입력 방지)
    setSet1a(rubber.set1_a?.toString() || '');
    setSet1b(rubber.set1_b?.toString() || '');
    setSet2a(rubber.set2_a?.toString() || '');
    setSet2b(rubber.set2_b?.toString() || '');
    setSet3a(rubber.set3_a?.toString() || '');
    setSet3b(rubber.set3_b?.toString() || '');
    // winner도 기존 데이터로 복원
    if (rubber.winning_club_id && clubA && rubber.winning_club_id === clubA.id) setSelectedWinner('a');
    else if (rubber.winning_club_id && clubB && rubber.winning_club_id === clubB.id) setSelectedWinner('b');
    else setSelectedWinner(null);
  }

  async function handleScoreSave() {
    if (!scoringRubber || !selectedWinner) return;
    if (!set1a || !set1b) { setScoreError('1세트 점수를 입력하세요.'); return; }
    if (setsPerRubber === 1) {
      const a = parseInt(set1a), b = parseInt(set1b);
      if (a === b) { setScoreError('1세트가 동점입니다. 점수를 확인하세요.'); return; }
      if (selectedWinner === 'a' && a <= b) { setScoreError('이긴 팀의 점수가 더 높아야 합니다.'); return; }
      if (selectedWinner === 'b' && b <= a) { setScoreError('이긴 팀의 점수가 더 높아야 합니다.'); return; }
    }
    if (setsPerRubber === 3) {
      if (!set2a || !set2b) { setScoreError('2세트 점수를 입력하세요.'); return; }
      const s1a=parseInt(set1a),s1b=parseInt(set1b),s2a=parseInt(set2a),s2b=parseInt(set2b);
      if (s1a === s1b || s2a === s2b) { setScoreError('각 세트는 동점일 수 없습니다.'); return; }
      const s1WinA = s1a > s1b, s2WinA = s2a > s2b;
      const needSet3 = s1WinA !== s2WinA;
      if (needSet3 && (!set3a || !set3b)) { setScoreError('세트 동률입니다. 3세트 점수를 입력하세요.'); return; }
      // ✅ 선택한 승자와 실제 세트 승자 일치 검증
      let aSets = (s1WinA ? 1 : 0) + (s2WinA ? 1 : 0);
      let bSets = 2 - aSets;
      if (needSet3 && set3a && set3b) {
        const s3a = parseInt(set3a), s3b = parseInt(set3b);
        if (s3a === s3b) { setScoreError('3세트는 동점일 수 없습니다.'); return; }
        if (s3a > s3b) aSets++; else bSets++;
      }
      if (selectedWinner === 'a' && aSets <= bSets) { setScoreError('선택한 승자와 실제 점수가 일치하지 않습니다.'); return; }
      if (selectedWinner === 'b' && bSets <= aSets) { setScoreError('선택한 승자와 실제 점수가 일치하지 않습니다.'); return; }
    }
    setScoreSaving(true); setScoreError('');
    try {
      // 그 대전 주장 PIN 확인 후 입력 (첫 입력만 — 정정은 운영본부)
      const { data, error: err } = await supabase.rpc('rpc_captain_record_score', {
        p_tie_id: tieId,
        p_pin: pinInput,
        p_rubber_id: scoringRubber,
        p_set1_a: parseInt(set1a), p_set1_b: parseInt(set1b),
        p_set2_a: set2a ? parseInt(set2a) : null, p_set2_b: set2b ? parseInt(set2b) : null,
        p_set3_a: set3a ? parseInt(set3a) : null, p_set3_b: set3b ? parseInt(set3b) : null,
      });
      if (err) { setScoreError(err.message); return; }
      if (data && !data.success) { setScoreError(data.error || '저장 실패'); return; }
      notifyIfTieFinished(tieId, tie?.status);   // 대전이 끝났으면 다음 대전 주장들에게 알림
      await loadRubbers(tieId);
      const { data: ut } = await supabase.from('ties').select('*').eq('id', tieId).single();
      if (ut) setTie(ut);
      setScoringRubber(null);
    } catch (err: any) { setScoreError(err.message || '저장 실패'); }
    finally { setScoreSaving(false); }
  }

  if (loading) return <div className="min-h-screen bg-page flex items-center justify-center text-faint">로딩중...</div>;
  if (error && step === 'pin' && !tie) return <div className="min-h-screen bg-page flex items-center justify-center px-6 text-center font-bold text-live">{error}</div>;
  const majority = tie ? Math.floor(tie.rubber_count / 2) + 1 : 0;
  const tieCompleted = tie?.status === 'completed';

  const ROUND_KR: Record<string, string> = {
    group: '예선', full_league: '풀리그',
    round_of_32: '32강', round_of_16: '16강',
    quarter: '8강', semi: '4강', final: '결승',
  };
  const showScore = step === 'revealed' && !!tie;
  const aWon = !!tie && tie.club_a_rubbers_won > tie.club_b_rubbers_won;
  const bWon = !!tie && tie.club_b_rubbers_won > tie.club_a_rubbers_won;

  return (
    <div className="min-h-screen bg-page text-body">
      {/* 내 대전 목록 — /pin 이 저장된 주장 PIN 으로 바로 목록을 보여 줌 (PIN 다시 안 넣음) */}
      <header className="bg-ink text-white sticky top-0 z-10">
        <div className="max-w-lg mx-auto pl-2 pr-3.5 py-2.5 flex items-center gap-1">
          <Link href="/pin?team=1" aria-label="내 대전 목록" className="shrink-0 w-11 h-11 rounded-full flex items-center justify-center">
            <Icon name="chevronLeft" size={20} />
          </Link>
          <Link href="/pin?team=1" className="flex-1 min-w-0">
            <h1 className="text-lg font-extrabold tracking-tight leading-tight">
              {step === 'revealed' ? (tieCompleted ? '대전 결과' : '대전 진행') : '오더 제출'}
            </h1>
            <span className="block text-sm text-white/75">내 대전 목록</span>
          </Link>
          {step === 'revealed' && !tieCompleted && (
            <span className={`${TAG} bg-white text-live`}><span className="w-2 h-2 rounded-full bg-live animate-pulse" />진행 중</span>
          )}
        </div>
      </header>

      <div className="max-w-lg mx-auto px-4 pt-3.5 pb-8 space-y-2.5">
        {/* ★ 라운드를 대전 카드 맨 위에 크게 — 같은 팀이 여러 라운드에 있을 때 혼동 방지 */}
        <div className="bg-ink text-white rounded-[22px] px-[18px] py-4 text-center">
          <div className="flex items-center justify-center gap-1.5 flex-wrap">
            <span className="text-[13.5px] font-bold text-white/75">단체전</span>
            {tie?.round && <span className={`${TAG} bg-ball text-ink`}>{ROUND_KR[tie.round] || tie.round}</span>}
            {teamMatchType && <span className={`${TAG} bg-white/15 text-white`}>{getMatchTypeShort(teamMatchType)}</span>}
          </div>
          {clubA && clubB && (
            <div className="mt-2 text-xl font-extrabold tracking-tight leading-snug">
              <span className={showScore && tieCompleted && aWon ? 'text-ball' : ''}>{clubA.name}</span>
              <span className="mx-2 text-sm font-bold text-ball">vs</span>
              <span className={showScore && tieCompleted && bWon ? 'text-ball' : ''}>{clubB.name}</span>
            </div>
          )}
          {showScore ? (
            <>
              <div className="tnum mt-2 text-[34px] font-black leading-none text-ball">{tie!.club_a_rubbers_won} - {tie!.club_b_rubbers_won}</div>
              <div className="mt-1.5 text-sm text-white/75">{majority}승 선승제 ({tie!.rubber_count}복식)</div>
            </>
          ) : (
            tie && <div className="mt-1 text-sm text-white/75">{tie.rubber_count}복식</div>
          )}
        </div>

        {step === 'pin' && sideChoice && clubA && clubB && (
          <div className="bg-white rounded-[20px] p-5 space-y-2.5">
            <h2 className="text-[17px] font-extrabold tracking-tight text-center">어느 팀 오더를 입력할까요?</h2>
            <p className="text-sm text-sub text-center">같은 클럽 팀끼리 붙은 대전이라 PIN 이 두 팀 다 맞습니다.</p>
            {([['a', clubA], ['b', clubB]] as const).map(([s, c]) => (
              <button key={s} onClick={() => pickSide(s)}
                className="press w-full min-h-[54px] rounded-2xl bg-soft2 text-ink text-[17px] font-extrabold">{c.name}</button>
            ))}
            <p className="text-[13px] text-faint text-center">한 팀 제출 뒤 화면 아래에서 다른 팀으로 바꿀 수 있습니다.</p>
          </div>
        )}

        {step === 'pin' && !sideChoice && (
          <div className="bg-white rounded-[20px] p-5 space-y-3">
            <h2 className="text-[17px] font-extrabold tracking-tight text-center">주장 인증</h2>
            <p className="text-sm text-sub text-center">주장 PIN 6자리를 입력하세요.</p>
            <input type="tel" maxLength={6} value={pinInput} onChange={e => setPinInput(e.target.value.replace(/\D/g, ''))} placeholder="000000" aria-label="주장 PIN 6자리"
              className="tnum w-full h-[68px] text-center text-[30px] font-extrabold tracking-[0.45em] pl-[0.45em] bg-white border-2 border-line rounded-[18px] outline-none focus:border-ink2 placeholder:text-[#c3ccc6]" autoFocus onKeyDown={e => e.key === 'Enter' && handlePinSubmit()} />
            {error && <p className="text-live text-sm font-semibold text-center">{error}</p>}
            <button onClick={handlePinSubmit} className={`${BTN} bg-ink text-white`}>확인</button>
          </div>
        )}

        {step === 'edit' && myClub && tie && (
         <div className="space-y-2.5">

          {/* 알림 구독 버튼 — 단체전 팀장 모드 + 현재 대회 스코프 */}
           <PinSubscribeButton pin={pinInput} mode="team" eventId={tie.event_id} />

            <div className={INFO}>
              <Icon name="clipboard" size={19} className="shrink-0 mt-px" />
              <span>
                <b className="block text-[15.5px]">{myClub.name} 라인업 작성</b>
                상대: {opponentClub?.name} · {tie.rubber_count}복식 · 제출 후 봉인됩니다.
              </span>
            </div>
            {lineups.map((lineup, idx) => {
              const emptyLocked = !lineup.empty && lineups.some(l => l.empty);
              return (
              <div key={idx} className="bg-white rounded-[20px] px-4 py-3.5">
                <div className="flex items-center gap-2">
                  <b className="flex-1 text-[17px] font-extrabold tracking-tight">복식 {idx+1}</b>
                  {allowEmptyOrder && (
                    <label className={`inline-flex items-center gap-[7px] min-h-[40px] text-sm font-semibold ${emptyLocked ? 'text-faint' : 'text-sub'}`}>
                      <input type="checkbox" checked={!!lineup.empty} className="w-[22px] h-[22px] accent-ink"
                        disabled={emptyLocked}
                        onChange={e => { const u = [...lineups]; u[idx] = { player1_id: '', player2_id: '', empty: e.target.checked }; setLineups(u); }} />
                      공오더
                    </label>
                  )}
                </div>
                {lineup.empty ? (
                  <p className="mt-2 px-[13px] py-[11px] rounded-[14px] bg-waitSoft text-wait text-[14.5px] font-bold">이 복식은 공오더로 제출됩니다. (비움 → 상대 6:0 승)</p>
                ) : (
                <div className="mt-2 space-y-2">
                  {[0,1].map(pIdx => (
                    <label key={pIdx} className="block text-[13.5px] font-semibold text-sub">
                      선수 {pIdx+1}
                      <select value={pIdx===0?lineup.player1_id:lineup.player2_id}
                        onChange={e => { const u=[...lineups]; if(pIdx===0)u[idx].player1_id=e.target.value;else u[idx].player2_id=e.target.value; setLineups(u); }}
                        className="mt-1 w-full h-[52px] border-[1.5px] border-line rounded-[14px] bg-white px-3 text-base font-semibold text-body">
                        <option value="">선수 선택</option>
                        {members.map(m => {
                          // 이미 다른 자리(다른 복식 포함)에 넣은 선수는 선택 불가 — 선수 중복 금지
                          const cur = pIdx===0?lineup.player1_id:lineup.player2_id;
                          const taken = m.id !== cur && lineups.some(l => !l.empty && (l.player1_id === m.id || l.player2_id === m.id));
                          return <option key={m.id} value={m.id} disabled={taken}>{m.name} ({getGenderLabel(m.gender)}) {m.grade?'- '+m.grade:''}{taken ? ' · 배정됨' : ''}</option>;
                        })}
                      </select>
                    </label>
                  ))}
                </div>
                )}
              </div>
              );
            })}
            {/* 복식이 많아도 스크롤 없이 누를 수 있게 화면 아래에 붙임 */}
            <div className="sticky bottom-0 -mx-4 px-4 pt-3 pb-4 bg-page border-t border-line">
              {error && <p className="mb-2 text-live text-sm font-semibold text-center">{error}</p>}
              <button onClick={handleSubmit} disabled={submitting} className={`${BTN} bg-ink text-white disabled:opacity-50`}>
                <Icon name="lock" size={20} />{submitting ? '제출중...' : '라인업 봉인 제출'}</button>
            </div>
          </div>
        )}

        {bothSides && (step === 'edit' || step === 'submitted') && myClub && opponentClub && clubA && (
          <button onClick={() => pickSide(opponentClub.id === clubA.id ? 'a' : 'b')}
            className="press w-full min-h-[50px] px-3 flex items-center justify-center gap-2 rounded-2xl bg-waitSoft text-[#7a4508] text-[15px] font-bold">
            <Icon name="swap" size={18} />{opponentClub.name} 오더 입력하기 (같은 PIN)
          </button>
        )}

        {step === 'submitted' && myClub && (
          <div className="space-y-2.5">
            <div className="bg-white rounded-[20px] px-5 py-6 text-center">
              <span className="mx-auto w-14 h-14 rounded-full bg-ball text-ink flex items-center justify-center"><Icon name="check" size={30} /></span>
              <p className="mt-3 text-[19px] font-extrabold tracking-tight">라인업 제출 완료!</p>
              <p className="text-[14.5px] text-sub mt-1.5">상대팀이 제출하면 양쪽 라인업이 동시에 공개됩니다.</p>
              <p className="text-[13px] text-faint mt-2">자동 확인중... (5초마다)</p>
            </div>
            <div className="bg-white rounded-[20px] px-4 py-3.5">
              <h3 className="text-[15px] font-extrabold text-sub mb-1">내 라인업</h3>
              {lineups.map((l, idx) => (
                <div key={idx} className={`flex items-center gap-2 min-h-[46px] ${idx > 0 ? 'border-t border-line' : ''}`}>
                  <span className="text-sm text-sub w-14 shrink-0">복식 {idx+1}</span>
                  <span className="text-base font-bold">{l.empty ? <span className="text-wait">공오더</span> : <>{members.find(m=>m.id===l.player1_id)?.name||'-'} / {members.find(m=>m.id===l.player2_id)?.name||'-'}</>}</span>
                </div>
              ))}
            </div>
            <div className="flex items-center justify-center gap-2 rounded-2xl bg-waitSoft px-4 py-3.5 text-[15px] font-bold text-[#7a4508]">
              <Icon name="clock" size={18} />상대팀 ({opponentClub?.name}): 대기중...
            </div>
            <button onClick={() => setStep('edit')} className={`${BTN} bg-white text-sub !text-base`}>라인업 수정</button>
          </div>
        )}

        {step === 'revealed' && (
          <div className="space-y-2.5">
            {tie && (
              <div className={INFO}>
                <Icon name={tieCompleted ? 'trophy' : 'unlock'} size={19} className="shrink-0 mt-px" />
                {tieCompleted ? (
                  <span><b className="block text-[15.5px]">대전 완료!</b>
                    {aWon || bWon ? `${aWon ? clubA?.name : clubB?.name} 승리` : '결과가 확정되었습니다.'}</span>
                ) : (
                  <span><b className="block text-[15.5px]">라인업 확정 · 경기 진행중</b>
                    양쪽 오더가 공개되었습니다. 끝난 복식의 점수를 입력하세요.</span>
                )}
              </div>
            )}

            {Array.from({ length: tie?.rubber_count||0 }, (_,i) => i+1).map(num => {
              const la = revealedLineups.find(l => l.rubber_number===num && l.club_id===clubA?.id);
              const lb = revealedLineups.find(l => l.rubber_number===num && l.club_id===clubB?.id);
              const rubber = rubbers.find(r => r.rubber_number===num);
              const isScoring = scoringRubber===rubber?.id;
              const hasScore = rubber?.set1_a!==null && rubber?.set1_a!==undefined;
              const isCompleted = rubber?.status==='completed';
              const winA = !!rubber?.winning_club_id && rubber.winning_club_id === clubA?.id;
              const winB = !!rubber?.winning_club_id && rubber.winning_club_id === clubB?.id;
              const pair = (l: typeof la, won: boolean) => (
                <div className="min-w-0">
                  {l && !l.player1_id && !l.player2_id
                    ? <div className="text-base font-bold text-wait">공오더</div>
                    : <div className={`text-[15.5px] leading-snug ${won ? 'font-extrabold text-accent' : 'font-bold'}`}>
                        <div>{getMemberName(l?.player1_id||'')}</div>
                        <div>{getMemberName(l?.player2_id||'')}</div>
                      </div>}
                </div>
              );
              return (
                <div key={num} className={`bg-white rounded-[20px] px-4 py-3.5 ${isScoring ? 'ring-[2.5px] ring-ink' : ''}`}>
                  <div className="flex items-center gap-2">
                    <b className="flex-1 text-[17px] font-extrabold tracking-tight">복식 {num}</b>
                    {isCompleted ? <span className={`${TAG} bg-soft2 text-ink`}>완료</span>
                      : isScoring ? <span className={`${TAG} bg-waitSoft text-wait`}>점수 입력 중</span>
                      : !hasScore ? <span className={`${TAG} bg-page text-sub`}>대기</span> : null}
                  </div>
                  <div className="mt-2.5 grid grid-cols-[1fr_auto_1fr] items-center gap-2 text-center">
                    <div className="text-[13px] font-bold text-sub truncate">{clubA?.name}</div>
                    <span />
                    <div className="text-[13px] font-bold text-sub truncate">{clubB?.name}</div>
                    {pair(la, winA)}
                    <span className="text-sm font-extrabold text-faint">VS</span>
                    {pair(lb, winB)}
                  </div>
                  {hasScore && !isScoring && (
                    <div className="mt-3 text-center px-3 py-2.5 bg-page rounded-[14px]">
                      <div className="tnum text-[21px] font-black">{rubber!.is_walkover ? <span className="text-wait">w.o</span> : <>{formatSetScore(rubber!.set1_a,rubber!.set1_b)}
                        {rubber!.set2_a!==null&&' / '+formatSetScore(rubber!.set2_a,rubber!.set2_b)}
                        {rubber!.set3_a!==null&&' / '+formatSetScore(rubber!.set3_a,rubber!.set3_b)}</>}</div>
                      {rubber!.winning_club_id && <div className="text-[13.5px] font-bold text-accent mt-0.5">승: {rubber!.winning_club_id===clubA?.id?clubA?.name:clubB?.name}</div>}
                      {rubber!.is_walkover && <div className="text-[13.5px] font-semibold text-wait mt-0.5">{rubber!.winning_club_id ? 'w.o — 부전승' : '양 팀 w.o — 승자 없음'}</div>}
                    </div>
                  )}
                  {!hasScore && !isScoring && !tieCompleted && rubber && myClub && (
                    <button onClick={() => startScoring(rubber)} className="press mt-3 w-full min-h-[50px] rounded-2xl bg-soft2 text-ink text-base font-extrabold">점수 입력</button>
                  )}
                  {isScoring && rubber && (
                    <div className="mt-3 space-y-2.5">
                      <div>
                        <p className="text-[14.5px] font-bold text-sub mb-2">이긴 팀을 선택하세요</p>
                        <div className="grid grid-cols-2 gap-1.5">
                          <button onClick={() => setSelectedWinner('a')} aria-pressed={selectedWinner==='a'} className={`${PICK} ${selectedWinner==='a'?'bg-ink border-ink text-white':'bg-white border-line text-sub'}`}>{clubA?.name}</button>
                          <button onClick={() => setSelectedWinner('b')} aria-pressed={selectedWinner==='b'} className={`${PICK} ${selectedWinner==='b'?'bg-ink border-ink text-white':'bg-white border-line text-sub'}`}>{clubB?.name}</button>
                        </div>
                      </div>
                      {selectedWinner && (<>
                        <ScoreRow label="1세트" aVal={set1a} bVal={set1b} setA={setSet1a} setB={setSet1b} clubA={clubA?.name} clubB={clubB?.name} />
                        {setsPerRubber===3 && (<>
                          <ScoreRow label="2세트" aVal={set2a} bVal={set2b} setA={setSet2a} setB={setSet2b} clubA={clubA?.name} clubB={clubB?.name} />
                          <ScoreRow label="3세트" aVal={set3a} bVal={set3b} setA={setSet3a} setB={setSet3b} clubA={clubA?.name} clubB={clubB?.name} />
                        </>)}
                        {scoreError && <p className="text-live text-[13.5px] font-semibold text-center">{scoreError}</p>}
                        <div className="grid grid-cols-[1fr_1.6fr] gap-2 pt-1">
                          <button onClick={() => {setScoringRubber(null);setScoreError('');}} className="min-h-[52px] rounded-2xl bg-page text-sub text-[15.5px] font-bold">취소</button>
                          <button onClick={handleScoreSave} disabled={scoreSaving} className="press min-h-[52px] rounded-2xl bg-ink text-white text-[17px] font-extrabold disabled:opacity-50">
                            {scoreSaving?'저장중...':'점수 확정'}</button>
                        </div>
                      </>)}
                    </div>
                  )}
                </div>
              );
            })}
            {!tieCompleted && !myClub && (
              <div className="bg-white rounded-[20px] p-4 space-y-2.5">
                <p className="text-[14.5px] text-sub text-center">점수 입력은 이 대전 주장 PIN 확인 후 가능합니다.</p>
                <div className="flex gap-2">
                  <input type="tel" maxLength={6} value={pinInput} onChange={e => setPinInput(e.target.value.replace(/\D/g, ''))} placeholder="주장 PIN 6자리"
                    className="tnum flex-1 min-w-0 h-[52px] text-center text-lg font-bold tracking-widest border-2 border-line rounded-2xl outline-none focus:border-ink2 placeholder:text-[#c3ccc6] placeholder:tracking-normal placeholder:font-semibold placeholder:text-base" onKeyDown={e => e.key === 'Enter' && handleScorePin()} />
                  <button onClick={handleScorePin} className="press shrink-0 h-[52px] px-5 rounded-2xl bg-ink text-white text-base font-extrabold">확인</button>
                </div>
                {scoreError && !scoringRubber && <p className="text-live text-[13.5px] font-semibold text-center">{scoreError}</p>}
              </div>
            )}
            {tieCompleted && <div className="flex items-center justify-center gap-2 bg-soft2 rounded-2xl px-3 py-3 text-center text-sm font-semibold text-sub"><Icon name="lock" size={16} className="shrink-0" />대전 완료 — 점수 수정은 운영본부에서만 가능합니다.</div>}
          </div>
        )}
      </div>
    </div>
  );
}

const TAG = 'inline-flex items-center gap-[5px] text-[12.5px] font-extrabold px-[9px] py-[3px] rounded-full whitespace-nowrap';
const BTN = 'press w-full min-h-[54px] rounded-2xl text-[17px] font-extrabold tracking-tight flex items-center justify-center gap-2';
const INFO = 'flex gap-2.5 bg-soft2 rounded-2xl px-3.5 py-3 text-[14.5px] text-ink';
const PICK = 'min-h-[50px] px-2 rounded-[14px] border-[1.5px] text-[15.5px] font-bold transition';

function ScoreRow({ label, aVal, bVal, setA, setB, clubA, clubB }: {
  label: string; aVal: string; bVal: string; setA: (v: string) => void; setB: (v: string) => void; clubA?: string; clubB?: string;
}) {
  const input = 'tnum w-full h-[52px] border-[1.5px] border-line rounded-[14px] bg-white text-center text-[22px] font-extrabold outline-none focus:border-ink2';
  return (
    <div className="grid grid-cols-[48px_1fr_12px_1fr] items-end gap-1.5">
      <span className="pb-3.5 text-[14.5px] font-bold text-sub">{label}</span>
      <div className="text-center min-w-0">
        <div className="text-[13px] font-semibold text-sub mb-0.5 truncate">{clubA}</div>
        <input type="number" inputMode="numeric" min="0" max="7" value={aVal} onChange={e => setA(e.target.value)} aria-label={`${clubA} ${label}`}
          className={input} />
      </div>
      <span className="pb-3.5 text-center font-extrabold text-faint">:</span>
      <div className="text-center min-w-0">
        <div className="text-[13px] font-semibold text-sub mb-0.5 truncate">{clubB}</div>
        <input type="number" inputMode="numeric" min="0" max="7" value={bVal} onChange={e => setB(e.target.value)} aria-label={`${clubB} ${label}`}
          className={input} />
      </div>
    </div>
  );
}
