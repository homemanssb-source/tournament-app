-- ============================================================
-- 048 개인전 기권 처리 · 조 이동 (대시보드, 메인 관리자)
--
-- 새로 추가만 한다. 기존 함수·트리거는 고치지 않는다.
--   · teams.withdrawn_at        기권 표시 (팀 행은 지우지 않음 — 앱A 비교·결과 전송이 안 꼬이게)
--   · rpc_team_withdraw         기권 처리 (p_apply=false 면 미리 보기만, 아무것도 안 바꿈)
--   · rpc_team_withdraw_cancel  기권 취소 (경기가 없는 팀만)
--   · rpc_team_move_group       조 이동 (p_apply=false 면 미리 보기만)
--
-- 기권 규칙
--   · 아직 한 경기도 안 한 팀 + 조 경기      → 조에서 빼고 그 팀의 대기 경기를 지움
--   · 그 밖의 남은 경기(상대가 정해진 것)     → 상대 승 "w.o" (기존 점수 수정과 같은 방식: UPDATE + advance_winner)
--   · 상대가 아직 안 정해진 본선 경기         → 건드리지 않고 목록으로 알려줌 (상대가 정해지면 w.o 입력)
-- 조 이동 규칙
--   · 두 조 모두 아직 시작 전(점수·진행 중 경기 없음)일 때만
--   · 옛 조의 그 팀 경기를 지우고, 새 조 기존 팀들과의 경기를 새로 만듦 (코트는 비어 있음)
--   · 옮긴 뒤 옛 조에 한 팀만 남으면 거절
-- 되돌리기: 048-rollback.sql
-- ============================================================

ALTER TABLE public.teams ADD COLUMN IF NOT EXISTS withdrawn_at timestamptz;

-- ── 메인 관리자 확인 (service_role 은 검증 스크립트용으로 통과) ──
CREATE OR REPLACE FUNCTION public._dash_require_admin()
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
BEGIN
  IF COALESCE(auth.role(), '') = 'service_role' THEN RETURN; END IF;
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM user_profiles up WHERE up.id = auth.uid() AND up.role = 'admin'
  ) THEN
    RAISE EXCEPTION '메인 관리자만 할 수 있습니다.';
  END IF;
END;
$function$;

-- ── 경기 한 줄 설명 (미리 보기용) ──
CREATE OR REPLACE FUNCTION public._match_brief(p_match_id uuid, p_team_id uuid)
 RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  SELECT jsonb_build_object(
    'match_num', m.match_num, 'stage', m.stage, 'round', m.round,
    'court', m.court, 'court_order', m.court_order, 'status', m.status,
    'opponent', COALESCE(o.team_name, '미정'))
  FROM matches m
  LEFT JOIN teams o ON o.id = CASE WHEN m.team_a_id = p_team_id THEN m.team_b_id ELSE m.team_a_id END
  WHERE m.id = p_match_id;
$function$;

-- ── 조 이동 (내부) — 검증 + (p_apply 일 때) 실행. 미리 보기 내용을 돌려준다 ──
-- p_skip_team_id: 미리 보기에서, 곧 기권으로 빠질 팀을 새 조 상대 목록에서 뺀다
CREATE OR REPLACE FUNCTION public._team_move_group(p_team_id uuid, p_to_group_id uuid, p_apply boolean, p_skip_team_id uuid DEFAULT NULL)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  v_team teams%ROWTYPE;
  v_to groups%ROWTYPE;
  v_from_id uuid;
  v_from_label text;
  v_from_left int := 0;
  v_removed jsonb := '[]'::jsonb;
  v_created jsonb := '[]'::jsonb;
  v_slot int;
  v_seq int;
  r RECORD;
BEGIN
  SELECT * INTO v_team FROM teams WHERE id = p_team_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '팀을 찾을 수 없습니다.'; END IF;
  IF v_team.withdrawn_at IS NOT NULL THEN RAISE EXCEPTION '기권 처리된 팀입니다. 먼저 기권을 취소하세요.'; END IF;
  SELECT * INTO v_to FROM groups WHERE id = p_to_group_id;
  IF NOT FOUND THEN RAISE EXCEPTION '옮길 조를 찾을 수 없습니다.'; END IF;
  IF v_to.event_id <> v_team.event_id OR v_to.division_id IS DISTINCT FROM v_team.division_id THEN
    RAISE EXCEPTION '같은 부서의 조로만 옮길 수 있습니다.';
  END IF;

  SELECT gm.group_id INTO v_from_id FROM group_members gm
   WHERE gm.team_id = p_team_id AND gm.event_id = v_team.event_id LIMIT 1;
  IF v_from_id = p_to_group_id THEN RAISE EXCEPTION '이미 그 조에 있습니다.'; END IF;

  -- 두 조 모두 시작 전이어야 한다
  IF EXISTS (SELECT 1 FROM matches m WHERE m.stage = 'GROUP' AND m.group_id IN (v_from_id, p_to_group_id)
              AND (m.status <> 'PENDING' OR m.score IS NOT NULL)) THEN
    RAISE EXCEPTION '이미 경기가 시작된 조는 옮길 수 없습니다.';
  END IF;
  -- 팀이 조 밖 경기(본선)에 이미 있으면 안 됨
  IF EXISTS (SELECT 1 FROM matches m WHERE m.stage <> 'GROUP' AND (m.team_a_id = p_team_id OR m.team_b_id = p_team_id)) THEN
    RAISE EXCEPTION '이미 본선 대진에 들어간 팀은 옮길 수 없습니다.';
  END IF;

  IF v_from_id IS NOT NULL THEN
    SELECT g.group_label INTO v_from_label FROM groups g WHERE g.id = v_from_id;
    SELECT count(*) INTO v_from_left FROM group_members gm WHERE gm.group_id = v_from_id AND gm.team_id <> p_team_id;
    IF v_from_left < 2 THEN
      RAISE EXCEPTION '옮기면 %에 한 팀만 남습니다. 다른 팀을 고르세요.', COALESCE(v_from_label, '옛 조');
    END IF;
    SELECT COALESCE(jsonb_agg(_match_brief(m.id, p_team_id) ORDER BY m.slot), '[]'::jsonb) INTO v_removed
      FROM matches m WHERE m.stage = 'GROUP' AND m.group_id = v_from_id
       AND (m.team_a_id = p_team_id OR m.team_b_id = p_team_id);
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('opponent', t.team_name) ORDER BY gm.seq NULLS LAST, gm.team_id), '[]'::jsonb)
    INTO v_created
    FROM group_members gm JOIN teams t ON t.id = gm.team_id
   WHERE gm.group_id = p_to_group_id AND gm.team_id IS DISTINCT FROM p_skip_team_id;

  IF p_apply THEN
    IF v_from_id IS NOT NULL THEN
      DELETE FROM matches m WHERE m.stage = 'GROUP' AND m.group_id = v_from_id
        AND (m.team_a_id = p_team_id OR m.team_b_id = p_team_id);
      DELETE FROM group_members gm WHERE gm.group_id = v_from_id AND gm.team_id = p_team_id;
    END IF;

    SELECT COALESCE(MAX(gm.seq), count(*)::int, 0) + 1 INTO v_seq FROM group_members gm WHERE gm.group_id = p_to_group_id;
    SELECT COALESCE(MAX(slot), 0) INTO v_slot FROM matches WHERE event_id = v_team.event_id;

    -- 새 조 기존 팀들과의 경기 (조 내 순번 순 — 기존 팀이 앞, 옮겨 온 팀이 뒤)
    FOR r IN SELECT gm.team_id FROM group_members gm WHERE gm.group_id = p_to_group_id
              ORDER BY gm.seq NULLS LAST, gm.team_id
    LOOP
      v_slot := v_slot + 1;
      INSERT INTO matches(match_num, event_id, division_id, division_name, stage, round, slot, group_id, team_a_id, team_b_id, status)
      VALUES (next_match_num(v_team.event_id), v_team.event_id, v_team.division_id, v_team.division_name,
              'GROUP', '조별', v_slot, p_to_group_id, r.team_id, p_team_id, 'PENDING');
    END LOOP;

    INSERT INTO group_members(group_id, team_id, event_id, division_id, seq)
    VALUES (p_to_group_id, p_team_id, v_team.event_id, v_team.division_id, v_seq);
    UPDATE teams SET group_id = p_to_group_id WHERE id = p_team_id;
  END IF;

  RETURN jsonb_build_object(
    'team', v_team.team_name, 'from_group', v_from_label, 'to_group', v_to.group_label,
    'from_left', v_from_left, 'to_size', jsonb_array_length(v_created) + 1,
    'removed', v_removed, 'created', v_created);
END;
$function$;

-- ── 조 이동 (화면용) ──
CREATE OR REPLACE FUNCTION public.rpc_team_move_group(p_team_id uuid, p_to_group_id uuid, p_apply boolean DEFAULT false)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  v_res jsonb;
  v_event uuid;
BEGIN
  PERFORM _dash_require_admin();
  v_res := _team_move_group(p_team_id, p_to_group_id, p_apply);
  IF p_apply THEN
    SELECT event_id INTO v_event FROM teams WHERE id = p_team_id;
    PERFORM log_audit(v_event, 'team_move_group', 'operator', COALESCE(auth.uid()::text, 'system'), 'teams', p_team_id, v_res);
  END IF;
  RETURN v_res || jsonb_build_object('success', true, 'applied', p_apply);
END;
$function$;

-- ── 기권 처리 ──
--   p_apply=false: 미리 보기 (아무것도 안 바꿈)
--   p_move_team_id: (선택) 줄어든 조로 옮겨 올 다른 조의 팀
CREATE OR REPLACE FUNCTION public.rpc_team_withdraw(p_team_id uuid, p_apply boolean DEFAULT false, p_move_team_id uuid DEFAULT NULL)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  v_team teams%ROWTYPE;
  v_group_id uuid;
  v_group_label text;
  v_group_size int := 0;
  v_played boolean;
  v_group_started boolean := false;
  v_remove_from_group boolean;
  v_delete jsonb := '[]'::jsonb;
  v_wo jsonb := '[]'::jsonb;
  v_later jsonb := '[]'::jsonb;
  v_candidates jsonb := '[]'::jsonb;
  v_move jsonb := NULL;
  v_opp uuid;
  v_pass int;
  v_n int;
  r RECORD;
BEGIN
  PERFORM _dash_require_admin();
  SELECT * INTO v_team FROM teams WHERE id = p_team_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '팀을 찾을 수 없습니다.'; END IF;
  IF v_team.withdrawn_at IS NOT NULL THEN RAISE EXCEPTION '이미 기권 처리된 팀입니다.'; END IF;

  SELECT gm.group_id, g.group_label INTO v_group_id, v_group_label
    FROM group_members gm JOIN groups g ON g.id = gm.group_id
   WHERE gm.team_id = p_team_id AND gm.event_id = v_team.event_id LIMIT 1;
  IF v_group_id IS NOT NULL THEN
    SELECT count(*) INTO v_group_size FROM group_members WHERE group_id = v_group_id;
    v_group_started := EXISTS (SELECT 1 FROM matches m WHERE m.stage = 'GROUP' AND m.group_id = v_group_id
                                AND (m.status <> 'PENDING' OR m.score IS NOT NULL));
  END IF;

  -- 이 팀이 실제로 한 경기(부전승 제외)나 진행 중인 경기가 있나
  v_played := EXISTS (SELECT 1 FROM matches m
     WHERE (m.team_a_id = p_team_id OR m.team_b_id = p_team_id)
       AND ((m.status = 'FINISHED' AND COALESCE(m.score, '') <> 'BYE') OR m.status = 'IN_PROGRESS'));
  -- 한 경기도 안 했으면 조에서 빼고 조 경기를 지운다
  v_remove_from_group := v_group_id IS NOT NULL AND NOT v_played;

  -- 미리 보기 목록
  FOR r IN SELECT m.* FROM matches m
            WHERE (m.team_a_id = p_team_id OR m.team_b_id = p_team_id) AND m.status <> 'FINISHED'
            ORDER BY m.stage DESC, m.slot
  LOOP
    v_opp := CASE WHEN r.team_a_id = p_team_id THEN r.team_b_id ELSE r.team_a_id END;
    IF r.stage = 'GROUP' AND v_remove_from_group THEN
      v_delete := v_delete || _match_brief(r.id, p_team_id);
    ELSIF v_opp IS NOT NULL THEN
      v_wo := v_wo || _match_brief(r.id, p_team_id);
    ELSE
      v_later := v_later || _match_brief(r.id, p_team_id);
    END IF;
  END LOOP;

  -- 조가 줄어들 때 옮겨 올 수 있는 팀: 같은 부서, 3팀 이상, 시작 전인 조 (내 조도 시작 전이어야 함)
  IF v_remove_from_group AND NOT v_group_started THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('team_id', t.id, 'team_name', t.team_name, 'group_label', g.group_label, 'group_size', s.n)
                              ORDER BY g.group_num, gm.seq NULLS LAST), '[]'::jsonb)
      INTO v_candidates
      FROM group_members gm
      JOIN groups g ON g.id = gm.group_id
      JOIN teams t ON t.id = gm.team_id
      JOIN (SELECT group_id, count(*) AS n FROM group_members GROUP BY group_id) s ON s.group_id = g.id
     WHERE g.event_id = v_team.event_id AND g.division_id = v_team.division_id AND g.id <> v_group_id
       AND s.n >= 3
       AND NOT EXISTS (SELECT 1 FROM matches m WHERE m.stage = 'GROUP' AND m.group_id = g.id
                        AND (m.status <> 'PENDING' OR m.score IS NOT NULL));
  END IF;

  IF p_move_team_id IS NOT NULL THEN
    IF NOT v_remove_from_group THEN RAISE EXCEPTION '이미 경기를 한 팀의 기권에는 조 이동을 함께 할 수 없습니다.'; END IF;
    IF p_move_team_id = p_team_id THEN RAISE EXCEPTION '기권하는 팀을 옮길 수는 없습니다.'; END IF;
  END IF;

  IF NOT p_apply THEN
    IF p_move_team_id IS NOT NULL THEN
      v_move := _team_move_group(p_move_team_id, v_group_id, false, p_team_id);   -- 검증 + 미리 보기
    END IF;
    RETURN jsonb_build_object('success', true, 'applied', false,
      'team', v_team.team_name, 'division', v_team.division_name,
      'played', v_played, 'group_label', v_group_label, 'group_size', v_group_size,
      'group_size_after', CASE WHEN v_remove_from_group THEN v_group_size - 1 ELSE v_group_size END,
      'remove_from_group', v_remove_from_group,
      'delete', v_delete, 'walkover', v_wo, 'later', v_later,
      'move_candidates', v_candidates, 'move', v_move);
  END IF;

  -- ── 실행 ──
  IF v_remove_from_group THEN
    DELETE FROM matches m WHERE m.stage = 'GROUP' AND m.group_id = v_group_id AND m.status = 'PENDING' AND m.score IS NULL
      AND (m.team_a_id = p_team_id OR m.team_b_id = p_team_id);
    DELETE FROM group_members gm WHERE gm.group_id = v_group_id AND gm.team_id = p_team_id;
    UPDATE teams SET group_id = NULL WHERE id = p_team_id;
  END IF;

  -- 남은 경기 w.o — 조 경기가 끝나며 본선 자리가 채워질 수 있어 몇 번 되풀이
  v_wo := '[]'::jsonb;
  FOR v_pass IN 1..4 LOOP
    v_n := 0;
    FOR r IN SELECT m.* FROM matches m
              WHERE (m.team_a_id = p_team_id OR m.team_b_id = p_team_id) AND m.status <> 'FINISHED'
                AND m.team_a_id IS NOT NULL AND m.team_b_id IS NOT NULL
              ORDER BY m.stage DESC, m.slot
              FOR UPDATE
    LOOP
      v_opp := CASE WHEN r.team_a_id = p_team_id THEN r.team_b_id ELSE r.team_a_id END;
      v_wo := v_wo || _match_brief(r.id, p_team_id);
      UPDATE matches SET score = 'w.o', winner_team_id = v_opp, status = 'FINISHED',
             locked_by_participant = false, locked_reason = '기권 처리',
             ended_at = COALESCE(ended_at, now())
       WHERE id = r.id;
      IF r.stage = 'FINALS' THEN PERFORM advance_winner(r.id); END IF;
      v_n := v_n + 1;
    END LOOP;
    EXIT WHEN v_n = 0;
  END LOOP;

  SELECT COALESCE(jsonb_agg(_match_brief(m.id, p_team_id) ORDER BY m.slot), '[]'::jsonb) INTO v_later
    FROM matches m WHERE (m.team_a_id = p_team_id OR m.team_b_id = p_team_id) AND m.status <> 'FINISHED';

  UPDATE teams SET withdrawn_at = now() WHERE id = p_team_id;

  IF p_move_team_id IS NOT NULL THEN
    v_move := _team_move_group(p_move_team_id, v_group_id, true);
  END IF;

  PERFORM log_audit(v_team.event_id, 'team_withdraw', 'operator', COALESCE(auth.uid()::text, 'system'), 'teams', p_team_id,
    jsonb_build_object('played', v_played, 'group', v_group_label, 'removed_from_group', v_remove_from_group,
                       'deleted', v_delete, 'walkover', v_wo, 'later', v_later, 'move', v_move));

  RETURN jsonb_build_object('success', true, 'applied', true,
    'team', v_team.team_name, 'played', v_played, 'group_label', v_group_label,
    'remove_from_group', v_remove_from_group,
    'delete', v_delete, 'walkover', v_wo, 'later', v_later, 'move', v_move);
END;
$function$;

-- ── 기권 취소 — 경기가 하나도 없는 팀만 (대회 전 기권). 조는 '조 이동'으로 다시 넣는다 ──
CREATE OR REPLACE FUNCTION public.rpc_team_withdraw_cancel(p_team_id uuid)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  v_team teams%ROWTYPE;
BEGIN
  PERFORM _dash_require_admin();
  SELECT * INTO v_team FROM teams WHERE id = p_team_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '팀을 찾을 수 없습니다.'; END IF;
  IF v_team.withdrawn_at IS NULL THEN RAISE EXCEPTION '기권 처리된 팀이 아닙니다.'; END IF;
  IF EXISTS (SELECT 1 FROM matches m WHERE m.team_a_id = p_team_id OR m.team_b_id = p_team_id) THEN
    RAISE EXCEPTION '기권으로 끝난 경기가 있는 팀입니다. 경기를 되돌리려면 점수 수정 화면을 쓰세요.';
  END IF;
  UPDATE teams SET withdrawn_at = NULL WHERE id = p_team_id;
  PERFORM log_audit(v_team.event_id, 'team_withdraw_cancel', 'operator', COALESCE(auth.uid()::text, 'system'), 'teams', p_team_id, '{}'::jsonb);
  RETURN jsonb_build_object('success', true, 'team', v_team.team_name);
END;
$function$;

-- ── 권한: 로그인한 사용자만 부를 수 있고, 함수 안에서 메인 관리자인지 다시 확인 ──
REVOKE EXECUTE ON FUNCTION public._dash_require_admin() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public._match_brief(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._team_move_group(uuid, uuid, boolean, uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.rpc_team_move_group(uuid, uuid, boolean) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.rpc_team_withdraw(uuid, boolean, uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.rpc_team_withdraw_cancel(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._dash_require_admin() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public._match_brief(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public._team_move_group(uuid, uuid, boolean, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.rpc_team_move_group(uuid, uuid, boolean) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.rpc_team_withdraw(uuid, boolean, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.rpc_team_withdraw_cancel(uuid) TO authenticated, service_role;

SELECT '048 applied' AS result;
