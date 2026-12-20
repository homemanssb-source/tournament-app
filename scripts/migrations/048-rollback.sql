-- 048 되돌리기 — 새로 추가한 함수만 지운다.
-- teams.withdrawn_at 칸은 남긴다 (기권 표시가 들어 있을 수 있고, 남아 있어도 다른 동작에 영향 없음).
DROP FUNCTION IF EXISTS public.rpc_team_withdraw_cancel(uuid);
DROP FUNCTION IF EXISTS public.rpc_team_withdraw(uuid, boolean, uuid);
DROP FUNCTION IF EXISTS public.rpc_team_move_group(uuid, uuid, boolean);
DROP FUNCTION IF EXISTS public._team_move_group(uuid, uuid, boolean, uuid);
DROP FUNCTION IF EXISTS public._match_brief(uuid, uuid);
DROP FUNCTION IF EXISTS public._dash_require_admin();
SELECT '048 rolled back' AS result;
