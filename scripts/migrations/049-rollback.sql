-- 049 되돌리기: 새 함수만 지움. clubs.withdrawn_at 칸은 남겨 둠(불참 표시 기록 보존, 다른 기능에 영향 없음).
DROP FUNCTION IF EXISTS public.rpc_club_withdraw_cancel(uuid);
DROP FUNCTION IF EXISTS public.rpc_club_withdraw(uuid, boolean, uuid);
DROP FUNCTION IF EXISTS public.rpc_club_move_group(uuid, uuid, boolean);
DROP FUNCTION IF EXISTS public._club_move_group(uuid, uuid, boolean, uuid);
DROP FUNCTION IF EXISTS public._club_make_rubbers(uuid);
DROP FUNCTION IF EXISTS public._club_tie_started(uuid);
DROP FUNCTION IF EXISTS public._tie_brief(uuid, uuid);
SELECT '049 rolled back' AS result;
