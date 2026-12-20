-- 049: 단체전 클럽 불참 처리 · 조 이동 (대시보드 메인 관리자 전용)
--
--   새 칸     : clubs.withdrawn_at (불참 표시 — 비어 있으면 지금과 똑같이 동작)
--   새 함수   : rpc_club_withdraw / rpc_club_withdraw_cancel / rpc_club_move_group
--               내부 도우미 _tie_brief / _club_tie_started / _club_make_rubbers / _club_move_group
--   기존 함수·트리거는 건드리지 않음. 부전승(w.o) 기록은 rpc_admin_pin_tie_walkover(030) 와 같은 방식
--   (남은 복식을 상대 승 6:0 is_walkover 로 채우고 rpc_calculate_tie_result 호출).
--   _dash_require_admin 은 048 에서 만든 것을 그대로 씀.
--
--   규칙
--   · 한 대전도 안 한 클럽: 조(또는 풀리그)에서 빼고 그 클럽의 대기 예선 대전을 지움. 클럽은 남기고 불참 표시.
--     (선택) 조가 작아지면 같은 부서의 다른 조(3클럽 이상 · 시작 전)에서 한 클럽을 옮겨 올 수 있음.
--   · 이미 대전을 한 클럽: 끝난 결과는 두고, 상대가 정해진 남은 대전을 상대 승 w.o 로 끝냄 (본선은 상대가 다음 라운드로).
--     상대가 아직 미정인 본선 대전은 건드리지 않고 알려 줌.
--   · 조 이동: 두 조 모두 시작 전일 때만. 옛 조 대전을 지우고 새 조 클럽들과의 대전을 만듦.
--   · p_apply = false 면 아무것도 바꾸지 않고 "이렇게 바뀝니다"만 돌려줌.
--
--   되돌리기: 049-rollback.sql

ALTER TABLE public.clubs ADD COLUMN IF NOT EXISTS withdrawn_at timestamptz;

-- 대전 한 줄 요약 (p_club_id 기준 상대 이름)
CREATE OR REPLACE FUNCTION public._tie_brief(p_tie_id uuid, p_club_id uuid)
 RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  SELECT jsonb_build_object(
    'round', t.round, 'court', t.court_number, 'court_order', t.court_order, 'status', t.status,
    'lineup', (COALESCE(t.club_a_lineup_submitted, false) OR COALESCE(t.club_b_lineup_submitted, false)),
    'opponent', COALESCE(o.name, '미정'))
  FROM ties t
  LEFT JOIN clubs o ON o.id = CASE WHEN t.club_a_id = p_club_id THEN t.club_b_id ELSE t.club_a_id END
  WHERE t.id = p_tie_id;
$function$;

-- 대전이 시작됐는가 (상태가 대기가 아니거나, 끝난 복식이 하나라도 있음)
CREATE OR REPLACE FUNCTION public._club_tie_started(p_tie_id uuid)
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  SELECT COALESCE((SELECT t.status <> 'pending' FROM ties t WHERE t.id = p_tie_id), false)
      OR EXISTS (SELECT 1 FROM tie_rubbers r WHERE r.tie_id = p_tie_id AND r.status = 'completed');
$function$;

-- 대전에 모자란 복식 칸을 만든다 (이미 있는 번호는 건너뜀)
CREATE OR REPLACE FUNCTION public._club_make_rubbers(p_tie_id uuid)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  v_n int;
BEGIN
  SELECT COALESCE(rubber_count, 3) INTO v_n FROM ties WHERE id = p_tie_id;
  INSERT INTO tie_rubbers(tie_id, rubber_number, rubber_type, status, pin_code)
  SELECT p_tie_id, n, 'doubles', 'pending', lpad(floor(random() * 1000000)::int::text, 6, '0')
    FROM generate_series(1, COALESCE(v_n, 3)) n
   WHERE NOT EXISTS (SELECT 1 FROM tie_rubbers r WHERE r.tie_id = p_tie_id AND r.rubber_number = n);
END;
$function$;

-- 조 이동 본체 (권한 확인 없음 — rpc_* 에서만 부름)
--   p_skip_club_id: 미리 보기에서 "곧 빠질 클럽"(불참 처리 중인 클럽)을 새 조 상대에서 뺌
CREATE OR REPLACE FUNCTION public._club_move_group(p_club_id uuid, p_to_group_id uuid, p_apply boolean, p_skip_club_id uuid DEFAULT NULL)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  v_club clubs%ROWTYPE;
  v_to groups%ROWTYPE;
  v_from_id uuid;
  v_from_label text;
  v_from_left int := 0;
  v_removed jsonb := '[]'::jsonb;
  v_created jsonb := '[]'::jsonb;
  v_order int;
  v_rc int;
  v_tie uuid;
  r RECORD;
BEGIN
  SELECT * INTO v_club FROM clubs WHERE id = p_club_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '클럽을 찾을 수 없습니다.'; END IF;
  IF v_club.withdrawn_at IS NOT NULL THEN RAISE EXCEPTION '불참 처리된 클럽입니다. 먼저 불참을 취소하세요.'; END IF;
  SELECT * INTO v_to FROM groups WHERE id = p_to_group_id;
  IF NOT FOUND THEN RAISE EXCEPTION '옮길 조를 찾을 수 없습니다.'; END IF;
  IF v_to.event_id <> v_club.event_id OR v_to.division_id IS DISTINCT FROM v_club.division_id THEN
    RAISE EXCEPTION '같은 부서의 조로만 옮길 수 있습니다.';
  END IF;

  IF EXISTS (SELECT 1 FROM team_standings ts WHERE ts.club_id = p_club_id AND ts.event_id = v_club.event_id AND ts.group_id IS NULL) THEN
    RAISE EXCEPTION '풀리그 부서의 클럽은 조 이동을 할 수 없습니다.';
  END IF;
  SELECT ts.group_id INTO v_from_id FROM team_standings ts
   WHERE ts.club_id = p_club_id AND ts.event_id = v_club.event_id AND ts.group_id IS NOT NULL LIMIT 1;
  IF v_from_id = p_to_group_id THEN RAISE EXCEPTION '이미 그 조에 있습니다.'; END IF;

  IF EXISTS (SELECT 1 FROM ties t WHERE t.round = 'group' AND t.group_id IN (v_from_id, p_to_group_id) AND _club_tie_started(t.id)) THEN
    RAISE EXCEPTION '이미 대전이 시작된 조는 옮길 수 없습니다.';
  END IF;
  IF EXISTS (SELECT 1 FROM ties t WHERE COALESCE(t.round, '') NOT IN ('group', 'full_league') AND (t.club_a_id = p_club_id OR t.club_b_id = p_club_id)) THEN
    RAISE EXCEPTION '이미 본선 대진에 들어간 클럽은 옮길 수 없습니다.';
  END IF;

  IF v_from_id IS NOT NULL THEN
    SELECT g.group_label INTO v_from_label FROM groups g WHERE g.id = v_from_id;
    SELECT count(*) INTO v_from_left FROM team_standings ts WHERE ts.group_id = v_from_id AND ts.club_id <> p_club_id;
    IF v_from_left < 2 THEN
      RAISE EXCEPTION '옮기면 %에 한 클럽만 남습니다. 다른 클럽을 고르세요.', COALESCE(v_from_label, '옛 조');
    END IF;
    SELECT COALESCE(jsonb_agg(_tie_brief(t.id, p_club_id) ORDER BY t.tie_order), '[]'::jsonb) INTO v_removed
      FROM ties t WHERE t.round = 'group' AND t.group_id = v_from_id
       AND (t.club_a_id = p_club_id OR t.club_b_id = p_club_id);
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('opponent', c.name) ORDER BY c.name), '[]'::jsonb)
    INTO v_created
    FROM team_standings ts JOIN clubs c ON c.id = ts.club_id
   WHERE ts.group_id = p_to_group_id AND ts.club_id IS DISTINCT FROM p_skip_club_id;

  IF p_apply THEN
    IF v_from_id IS NOT NULL THEN
      DELETE FROM team_lineups l WHERE l.tie_id IN (SELECT t.id FROM ties t WHERE t.round = 'group' AND t.group_id = v_from_id
                                                      AND (t.club_a_id = p_club_id OR t.club_b_id = p_club_id));
      DELETE FROM tie_rubbers x WHERE x.tie_id IN (SELECT t.id FROM ties t WHERE t.round = 'group' AND t.group_id = v_from_id
                                                     AND (t.club_a_id = p_club_id OR t.club_b_id = p_club_id));
      DELETE FROM ties t WHERE t.round = 'group' AND t.group_id = v_from_id
        AND (t.club_a_id = p_club_id OR t.club_b_id = p_club_id);
      DELETE FROM team_standings ts WHERE ts.group_id = v_from_id AND ts.club_id = p_club_id;
    END IF;

    v_rc := COALESCE(fn_team_rubber_count(v_club.event_id, v_club.division_id), 3);
    SELECT COALESCE(MAX(t.tie_order), 0) INTO v_order FROM ties t WHERE t.round = 'group' AND t.group_id = p_to_group_id;

    FOR r IN SELECT ts.club_id FROM team_standings ts JOIN clubs c ON c.id = ts.club_id
              WHERE ts.group_id = p_to_group_id ORDER BY c.name, ts.club_id
    LOOP
      v_order := v_order + 1;
      INSERT INTO ties(event_id, division_id, group_id, round, tie_order, club_a_id, club_b_id, rubber_count, status)
      VALUES (v_club.event_id, v_club.division_id, p_to_group_id, 'group', v_order, r.club_id, p_club_id, v_rc, 'pending')
      RETURNING id INTO v_tie;
      PERFORM _club_make_rubbers(v_tie);
    END LOOP;

    INSERT INTO team_standings(event_id, group_id, club_id) VALUES (v_club.event_id, p_to_group_id, p_club_id);
  END IF;

  RETURN jsonb_build_object(
    'club', v_club.name, 'from_group', v_from_label, 'to_group', v_to.group_label,
    'from_left', v_from_left, 'to_size', jsonb_array_length(v_created) + 1,
    'removed', v_removed, 'created', v_created);
END;
$function$;

CREATE OR REPLACE FUNCTION public.rpc_club_move_group(p_club_id uuid, p_to_group_id uuid, p_apply boolean DEFAULT false)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  v_res jsonb;
  v_event uuid;
BEGIN
  PERFORM _dash_require_admin();
  v_res := _club_move_group(p_club_id, p_to_group_id, p_apply);
  IF p_apply THEN
    SELECT event_id INTO v_event FROM clubs WHERE id = p_club_id;
    PERFORM log_audit(v_event, 'club_move_group', 'operator', COALESCE(auth.uid()::text, 'system'), 'clubs', p_club_id, v_res);
  END IF;
  RETURN v_res || jsonb_build_object('success', true, 'applied', p_apply);
END;
$function$;

CREATE OR REPLACE FUNCTION public.rpc_club_withdraw(p_club_id uuid, p_apply boolean DEFAULT false, p_move_club_id uuid DEFAULT NULL)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  v_club clubs%ROWTYPE;
  v_placed boolean := false;       -- 조 또는 풀리그에 들어 있음
  v_group_id uuid;                 -- 조 (풀리그면 NULL)
  v_group_label text;
  v_group_size int := 0;
  v_played boolean;
  v_group_started boolean := false;
  v_remove boolean;
  v_delete jsonb := '[]'::jsonb;
  v_wo jsonb := '[]'::jsonb;
  v_later jsonb := '[]'::jsonb;
  v_candidates jsonb := '[]'::jsonb;
  v_move jsonb := NULL;
  v_opp uuid;
  v_a boolean;
  v_pass int;
  v_n int;
  r RECORD;
BEGIN
  PERFORM _dash_require_admin();
  SELECT * INTO v_club FROM clubs WHERE id = p_club_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '클럽을 찾을 수 없습니다.'; END IF;
  IF v_club.withdrawn_at IS NOT NULL THEN RAISE EXCEPTION '이미 불참 처리된 클럽입니다.'; END IF;

  SELECT true, ts.group_id INTO v_placed, v_group_id FROM team_standings ts
   WHERE ts.club_id = p_club_id AND ts.event_id = v_club.event_id ORDER BY ts.group_id NULLS LAST LIMIT 1;
  v_placed := COALESCE(v_placed, false);
  IF v_group_id IS NOT NULL THEN
    SELECT g.group_label INTO v_group_label FROM groups g WHERE g.id = v_group_id;
    SELECT count(*) INTO v_group_size FROM team_standings WHERE group_id = v_group_id;
    v_group_started := EXISTS (SELECT 1 FROM ties t WHERE t.round = 'group' AND t.group_id = v_group_id AND _club_tie_started(t.id));
  ELSIF v_placed THEN
    v_group_label := '풀리그';
    SELECT count(*) INTO v_group_size FROM team_standings ts JOIN clubs c ON c.id = ts.club_id
     WHERE ts.event_id = v_club.event_id AND ts.group_id IS NULL AND c.division_id IS NOT DISTINCT FROM v_club.division_id;
  END IF;

  -- "대전을 한 클럽" = 끝났거나 진행 중인 대전이 하나라도 있음 (부전승 자리만 있는 것은 제외)
  v_played := EXISTS (SELECT 1 FROM ties t
     WHERE (t.club_a_id = p_club_id OR t.club_b_id = p_club_id)
       AND COALESCE(t.is_bye, false) = false AND t.status <> 'bye'
       AND t.club_a_id IS NOT NULL AND t.club_b_id IS NOT NULL
       AND _club_tie_started(t.id));
  v_remove := v_placed AND NOT v_played;

  FOR r IN SELECT t.* FROM ties t
            WHERE (t.club_a_id = p_club_id OR t.club_b_id = p_club_id) AND t.status NOT IN ('completed', 'bye')
              AND COALESCE(t.is_bye, false) = false
            ORDER BY (COALESCE(t.round, 'group') IN ('group', 'full_league')) DESC, t.tie_order
  LOOP
    v_opp := CASE WHEN r.club_a_id = p_club_id THEN r.club_b_id ELSE r.club_a_id END;
    IF COALESCE(r.round, 'group') IN ('group', 'full_league') AND v_remove THEN
      v_delete := v_delete || _tie_brief(r.id, p_club_id);
    ELSIF v_opp IS NOT NULL THEN
      v_wo := v_wo || _tie_brief(r.id, p_club_id);
    ELSE
      v_later := v_later || _tie_brief(r.id, p_club_id);
    END IF;
  END LOOP;

  -- 옮겨 올 후보: 같은 부서의 다른 조, 3클럽 이상, 시작 전
  IF v_remove AND v_group_id IS NOT NULL AND NOT v_group_started THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('club_id', c.id, 'club_name', c.name, 'group_label', g.group_label, 'group_size', s.n)
                              ORDER BY g.group_num, c.name), '[]'::jsonb)
      INTO v_candidates
      FROM team_standings ts
      JOIN groups g ON g.id = ts.group_id
      JOIN clubs c ON c.id = ts.club_id
      JOIN (SELECT group_id, count(*) AS n FROM team_standings WHERE group_id IS NOT NULL GROUP BY group_id) s ON s.group_id = g.id
     WHERE g.event_id = v_club.event_id AND g.division_id IS NOT DISTINCT FROM v_club.division_id AND g.id <> v_group_id
       AND s.n >= 3
       AND NOT EXISTS (SELECT 1 FROM ties t WHERE t.round = 'group' AND t.group_id = g.id AND _club_tie_started(t.id))
       AND NOT EXISTS (SELECT 1 FROM ties t WHERE COALESCE(t.round, '') NOT IN ('group', 'full_league') AND (t.club_a_id = c.id OR t.club_b_id = c.id));
  END IF;

  IF p_move_club_id IS NOT NULL THEN
    IF NOT v_remove OR v_group_id IS NULL THEN RAISE EXCEPTION '이 클럽의 불참에는 조 이동을 함께 할 수 없습니다.'; END IF;
    IF p_move_club_id = p_club_id THEN RAISE EXCEPTION '불참하는 클럽을 옮길 수는 없습니다.'; END IF;
  END IF;

  IF NOT p_apply THEN
    IF p_move_club_id IS NOT NULL THEN
      v_move := _club_move_group(p_move_club_id, v_group_id, false, p_club_id);   -- 검증 + 미리 보기
    END IF;
    RETURN jsonb_build_object('success', true, 'applied', false,
      'club', v_club.name, 'played', v_played, 'placed', v_placed,
      'group_label', v_group_label, 'group_size', v_group_size,
      'group_size_after', CASE WHEN v_remove THEN v_group_size - 1 ELSE v_group_size END,
      'remove_from_group', v_remove, 'is_league', (v_placed AND v_group_id IS NULL),
      'delete', v_delete, 'walkover', v_wo, 'later', v_later,
      'move_candidates', v_candidates, 'move', v_move);
  END IF;

  -- ── 실제 처리 ──
  IF v_remove THEN
    DELETE FROM team_lineups l WHERE l.tie_id IN (
      SELECT t.id FROM ties t WHERE COALESCE(t.round, 'group') IN ('group', 'full_league')
         AND (t.club_a_id = p_club_id OR t.club_b_id = p_club_id) AND NOT _club_tie_started(t.id));
    DELETE FROM tie_rubbers x WHERE x.tie_id IN (
      SELECT t.id FROM ties t WHERE COALESCE(t.round, 'group') IN ('group', 'full_league')
         AND (t.club_a_id = p_club_id OR t.club_b_id = p_club_id) AND t.status = 'pending')
      AND NOT EXISTS (SELECT 1 FROM tie_rubbers y WHERE y.tie_id = x.tie_id AND y.status = 'completed');
    DELETE FROM ties t WHERE COALESCE(t.round, 'group') IN ('group', 'full_league')
       AND (t.club_a_id = p_club_id OR t.club_b_id = p_club_id) AND t.status = 'pending'
       AND NOT EXISTS (SELECT 1 FROM tie_rubbers y WHERE y.tie_id = t.id);
    DELETE FROM team_standings ts WHERE ts.club_id = p_club_id AND ts.event_id = v_club.event_id;
  END IF;

  -- 남은 대전(상대가 정해진 것): 상대 승 w.o. 본선은 rpc_calculate_tie_result 가 다음 라운드로 올림.
  v_wo := '[]'::jsonb;
  FOR v_pass IN 1..4 LOOP
    v_n := 0;
    FOR r IN SELECT t.* FROM ties t
              WHERE (t.club_a_id = p_club_id OR t.club_b_id = p_club_id) AND t.status NOT IN ('completed', 'bye')
                AND COALESCE(t.is_bye, false) = false
                AND t.club_a_id IS NOT NULL AND t.club_b_id IS NOT NULL
              ORDER BY (COALESCE(t.round, 'group') IN ('group', 'full_league')) DESC, t.tie_order
              FOR UPDATE
    LOOP
      v_opp := CASE WHEN r.club_a_id = p_club_id THEN r.club_b_id ELSE r.club_a_id END;
      v_a := (v_opp = r.club_a_id);
      v_wo := v_wo || _tie_brief(r.id, p_club_id);
      PERFORM _club_make_rubbers(r.id);
      UPDATE tie_rubbers SET
        status = 'completed', is_walkover = true, winning_club_id = v_opp,
        set1_a = CASE WHEN v_a THEN 6 ELSE 0 END, set1_b = CASE WHEN v_a THEN 0 ELSE 6 END,
        set2_a = NULL, set2_b = NULL, set3_a = NULL, set3_b = NULL,
        sets_won_a = CASE WHEN v_a THEN 1 ELSE 0 END, sets_won_b = CASE WHEN v_a THEN 0 ELSE 1 END
      WHERE tie_id = r.id AND status <> 'completed';
      PERFORM rpc_calculate_tie_result(r.id);
      v_n := v_n + 1;
    END LOOP;
    EXIT WHEN v_n = 0;
  END LOOP;

  SELECT COALESCE(jsonb_agg(_tie_brief(t.id, p_club_id) ORDER BY t.tie_order), '[]'::jsonb) INTO v_later
    FROM ties t WHERE (t.club_a_id = p_club_id OR t.club_b_id = p_club_id) AND t.status NOT IN ('completed', 'bye')
     AND COALESCE(t.is_bye, false) = false;

  UPDATE clubs SET withdrawn_at = now() WHERE id = p_club_id;

  IF p_move_club_id IS NOT NULL THEN
    v_move := _club_move_group(p_move_club_id, v_group_id, true);
  END IF;

  PERFORM log_audit(v_club.event_id, 'club_withdraw', 'operator', COALESCE(auth.uid()::text, 'system'), 'clubs', p_club_id,
    jsonb_build_object('played', v_played, 'group', v_group_label, 'removed_from_group', v_remove,
                       'deleted', v_delete, 'walkover', v_wo, 'later', v_later, 'move', v_move));

  RETURN jsonb_build_object('success', true, 'applied', true,
    'club', v_club.name, 'played', v_played, 'group_label', v_group_label,
    'remove_from_group', v_remove,
    'delete', v_delete, 'walkover', v_wo, 'later', v_later, 'move', v_move);
END;
$function$;

-- 불참 취소: 대전이 하나도 없는 클럽만 (대전 전 불참을 잘못 눌렀을 때). 조에는 [조 이동]으로 다시 넣음.
CREATE OR REPLACE FUNCTION public.rpc_club_withdraw_cancel(p_club_id uuid)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  v_club clubs%ROWTYPE;
BEGIN
  PERFORM _dash_require_admin();
  SELECT * INTO v_club FROM clubs WHERE id = p_club_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '클럽을 찾을 수 없습니다.'; END IF;
  IF v_club.withdrawn_at IS NULL THEN RAISE EXCEPTION '불참 처리된 클럽이 아닙니다.'; END IF;
  IF EXISTS (SELECT 1 FROM ties t WHERE t.club_a_id = p_club_id OR t.club_b_id = p_club_id) THEN
    RAISE EXCEPTION '불참으로 끝난 대전이 있는 클럽입니다. 대전을 되돌리려면 점수 정정을 쓰세요.';
  END IF;
  UPDATE clubs SET withdrawn_at = NULL WHERE id = p_club_id;
  PERFORM log_audit(v_club.event_id, 'club_withdraw_cancel', 'operator', COALESCE(auth.uid()::text, 'system'), 'clubs', p_club_id, '{}'::jsonb);
  RETURN jsonb_build_object('success', true, 'club', v_club.name);
END;
$function$;

REVOKE EXECUTE ON FUNCTION public._tie_brief(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._club_tie_started(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._club_make_rubbers(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._club_move_group(uuid, uuid, boolean, uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.rpc_club_move_group(uuid, uuid, boolean) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.rpc_club_withdraw(uuid, boolean, uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.rpc_club_withdraw_cancel(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._tie_brief(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public._club_tie_started(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public._club_make_rubbers(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public._club_move_group(uuid, uuid, boolean, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.rpc_club_move_group(uuid, uuid, boolean) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.rpc_club_withdraw(uuid, boolean, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.rpc_club_withdraw_cancel(uuid) TO authenticated, service_role;

SELECT '049 applied' AS result;
