-- 050 되돌리기
-- ① 포장 함수를 지우고 원래 함수 이름을 되돌림 (본문은 처음부터 바뀐 적 없음). 이미 쌓인 기록은 남겨 둠.
DROP FUNCTION IF EXISTS public.rpc_pin_submit_score(text, uuid, text, uuid);
ALTER FUNCTION public._pin_submit_score_core(text, uuid, text, uuid) RENAME TO rpc_pin_submit_score;
REVOKE EXECUTE ON FUNCTION public.rpc_pin_submit_score(text, uuid, text, uuid) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.rpc_pin_submit_score(text, uuid, text, uuid) TO anon, authenticated, service_role;
-- ② 보기 전용 계정을 보통 계정으로 돌린 뒤 역할 삭제
UPDATE auth.users SET role = 'authenticated' WHERE role = 'viewer_ro';
REVOKE viewer_ro FROM authenticator;
DROP ROLE IF EXISTS viewer_ro;
SELECT '050 rolled back' AS result;
