-- ============================================================
-- 050: ① 선수(PIN) 점수 입력 기록 남기기  ② 점검용 보기 전용 계정 역할
-- 되돌리기: 050-rollback.sql
--
-- ① 지금까지 선수가 PIN 화면에서 넣은 점수는 audit_log 에 남지 않았다 (운영자·경기장 입력만 남음).
--    실서버의 rpc_pin_submit_score 본문은 한 글자도 바꾸지 않는다:
--    이름만 _pin_submit_score_core 로 바꾸고, 같은 이름·같은 인자의 얇은 포장 함수가
--    core 를 부른 뒤 기록 한 줄을 남긴다. 기록이 실패해도 점수 저장은 그대로 된다.
--    ⚠️ 앞으로 점수 입력 규칙을 고칠 때는 _pin_submit_score_core 를 고칠 것.
--
-- ② viewer_ro = "익명 방문자(anon)와 똑같은 권한"만 가진 DB 역할.
--    로그인은 되지만 DB 가 모든 쓰기를 거절하고, PIN·토큰 표는 anon 처럼 읽지 못한다.
--    기존 표·정책·함수는 하나도 바꾸지 않는다 (역할 하나를 더할 뿐).
--    계정에 적용: UPDATE auth.users SET role = 'viewer_ro' WHERE email = '<점검용 계정>';
-- ============================================================

-- ① ─────────────────────────────────────────────────────────
DO $$
BEGIN
  IF to_regprocedure('public._pin_submit_score_core(text,uuid,text,uuid)') IS NULL THEN
    ALTER FUNCTION public.rpc_pin_submit_score(text, uuid, text, uuid) RENAME TO _pin_submit_score_core;
  END IF;
END $$;
REVOKE EXECUTE ON FUNCTION public._pin_submit_score_core(text, uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public._pin_submit_score_core(text, uuid, text, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.rpc_pin_submit_score(p_token text, p_match_id uuid, p_score text, p_winner_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_res jsonb;
  v_team uuid;
  v_event uuid;
BEGIN
  v_res := _pin_submit_score_core(p_token, p_match_id, p_score, p_winner_id);   -- 검사·저장은 예전 그대로
  BEGIN
    SELECT team_id, event_id INTO v_team, v_event FROM pin_sessions WHERE token = p_token;
    PERFORM log_audit(v_event, 'pin_submit_score', 'pin_user', v_team::text, 'matches', p_match_id,
      jsonb_build_object('score', v_res->>'score', 'winner_team_id', v_res->>'winner_team_id', 'input', p_score));
  EXCEPTION WHEN OTHERS THEN
    NULL;   -- 기록 실패가 점수 저장을 막지 않게
  END;
  RETURN v_res;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.rpc_pin_submit_score(text, uuid, text, uuid) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.rpc_pin_submit_score(text, uuid, text, uuid) TO anon, authenticated, service_role;

-- ② ─────────────────────────────────────────────────────────
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'viewer_ro') THEN
    CREATE ROLE viewer_ro NOLOGIN INHERIT;
  END IF;
END $$;
GRANT anon TO viewer_ro;            -- 권한 = 익명 방문자와 같음
GRANT viewer_ro TO authenticator;   -- 로그인한 요청이 이 역할로 바뀔 수 있게

SELECT '050 applied' AS result;
