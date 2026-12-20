// 050 오프라인 검증 (PGlite) — 실서버 DB를 건드리지 않음
//   실행: (pglite 가 설치된 폴더에 복사 후) node test-050-pglite.mjs <phase2-frontend/scripts/migrations 경로>
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'fs'
const db = new PGlite()
let pass = 0, fail = 0
const check = (ok, label, detail) => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && detail !== undefined ? '  → ' + JSON.stringify(detail) : ''}`) }
const dir = process.argv[2]
const T = '00000000-0000-0000-0000-000000000001', M = '00000000-0000-0000-0000-000000000002', E = '00000000-0000-0000-0000-000000000003'
await db.exec(`
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE ROLE authenticator NOINHERIT;
GRANT anon, authenticated, service_role TO authenticator;
CREATE SCHEMA auth; CREATE TABLE auth.users (id uuid, email text, role text);
CREATE TABLE pin_sessions (token text, team_id uuid, event_id uuid);
INSERT INTO pin_sessions VALUES ('tok', '${T}', '${E}');
CREATE TABLE matches (id uuid PRIMARY KEY, score text, status text);
INSERT INTO matches VALUES ('${M}', NULL, 'PENDING');
CREATE TABLE team_pins (team_id uuid, pin_plain text);
CREATE TABLE audit_log (event_id uuid, action text, actor_type text, actor_id text, target_table text, target_id uuid, details jsonb);
CREATE TABLE _sw (broken boolean); INSERT INTO _sw VALUES (false);
CREATE FUNCTION log_audit(e uuid, a text, t text, i text, tb text, r uuid, d jsonb) RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN IF (SELECT broken FROM _sw) THEN RAISE EXCEPTION 'audit down'; END IF; INSERT INTO audit_log VALUES (e,a,t,i,tb,r,d); END $$;
-- 실서버 함수 흉내: 본문에 표시를 넣어 "본문이 안 바뀜"을 확인
CREATE FUNCTION rpc_pin_submit_score(p_token text, p_match_id uuid, p_score text, p_winner_id uuid DEFAULT NULL::uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  /* ORIGINAL-BODY */
  IF NOT EXISTS (SELECT 1 FROM pin_sessions WHERE token = p_token) THEN RAISE EXCEPTION 'PIN 세션이 만료되었습니다.'; END IF;
  IF (SELECT status FROM matches WHERE id = p_match_id) = 'FINISHED' THEN RAISE EXCEPTION '이미 완료된 경기입니다.'; END IF;
  UPDATE matches SET score = p_score, status = 'FINISHED' WHERE id = p_match_id;
  RETURN jsonb_build_object('success', true, 'match_id', p_match_id, 'score', p_score, 'winner_team_id', '${T}');
END $$;
GRANT EXECUTE ON FUNCTION rpc_pin_submit_score(text,uuid,text,uuid) TO anon, authenticated, service_role;
ALTER TABLE matches ENABLE ROW LEVEL SECURITY; ALTER TABLE team_pins ENABLE ROW LEVEL SECURITY;
CREATE POLICY pub_read ON matches FOR SELECT TO public USING (true);
CREATE POLICY op_all ON matches FOR ALL TO authenticated USING (true) WITH CHECK (true);
CREATE POLICY op_pins ON team_pins FOR ALL TO authenticated USING (true) WITH CHECK (true);
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT SELECT ON matches TO anon; GRANT ALL ON matches, team_pins TO authenticated;
`)
const sql = readFileSync(dir + '/050-pin-score-audit-viewer.sql', 'utf8')
await db.exec(sql); await db.exec(sql)   // 두 번 실행해도 됨
const one = async q => (await db.query(q)).rows[0]
const err = async q => { try { await db.exec(q); return null } catch (e) { return e.message } }

check((await one(`SELECT prosrc FROM pg_proc WHERE proname = '_pin_submit_score_core'`)).prosrc.includes('ORIGINAL-BODY'), '원래 함수 본문이 그대로 core 로 남음')
check((await one(`SELECT count(*)::int n FROM pg_proc WHERE proname = '_pin_submit_score_core'`)).n === 1, '두 번 실행해도 core 는 하나')
check(!(await one(`SELECT has_function_privilege('anon', 'public._pin_submit_score_core(text,uuid,text,uuid)', 'EXECUTE') x`)).x, 'core 는 익명이 직접 못 부름')
check((await one(`SELECT has_function_privilege('anon', 'public.rpc_pin_submit_score(text,uuid,text,uuid)', 'EXECUTE') x`)).x, '포장 함수는 익명(선수)이 부를 수 있음')

await db.exec(`SET ROLE anon`)
const r = await one(`SELECT rpc_pin_submit_score('tok', '${M}', '6:4') r`)
await db.exec(`RESET ROLE`)
check(r.r.success === true && r.r.score === '6:4', '선수 점수 저장 결과가 예전과 같은 모양', r.r)
const a = await one(`SELECT * FROM audit_log`)
check(a && a.action === 'pin_submit_score' && a.actor_type === 'pin_user' && a.actor_id === T && a.target_id === M && a.details.score === '6:4' && a.event_id === E, '기록 한 줄이 남음 (팀·경기·점수)', a)
const e1 = await err(`SELECT rpc_pin_submit_score('tok', '${M}', '6:3')`)
check(/이미 완료/.test(e1 || ''), '거절되는 입력은 예전 오류 그대로', e1)
const e2 = await err(`SELECT rpc_pin_submit_score('bad', '${M}', '6:3')`)
check(/세션이 만료/.test(e2 || ''), '잘못된 토큰도 예전 오류 그대로', e2)
check((await one(`SELECT count(*)::int n FROM audit_log`)).n === 1, '거절된 입력은 기록되지 않음')
await db.exec(`UPDATE matches SET status = 'PENDING', score = NULL; UPDATE _sw SET broken = true`)
const r2 = await one(`SELECT rpc_pin_submit_score('tok', '${M}', '6:2') r`)
check(r2.r.success === true && (await one(`SELECT score FROM matches`)).score === '6:2', '기록이 실패해도 점수는 저장됨')
await db.exec(`UPDATE _sw SET broken = false`)

// 보기 전용 역할
check((await one(`SELECT pg_has_role('authenticator', 'viewer_ro', 'MEMBER') x`)).x, 'authenticator 가 viewer_ro 로 바뀔 수 있음')
await db.exec(`SET ROLE viewer_ro`)
check((await one(`SELECT count(*)::int n FROM matches`)).n === 1, '보기 전용: 공개 표는 읽힘')
check(/permission denied/.test(await err(`UPDATE matches SET score = 'x'`) || ''), '보기 전용: 수정 거절')
check(/permission denied/.test(await err(`INSERT INTO matches VALUES (gen_random_uuid(), NULL, 'PENDING')`) || ''), '보기 전용: 추가 거절')
check(/permission denied/.test(await err(`DELETE FROM matches`) || ''), '보기 전용: 삭제 거절')
check(/permission denied/.test(await err(`SELECT * FROM team_pins`) || ''), '보기 전용: PIN 표 읽기 거절')
await db.exec(`RESET ROLE; SET ROLE authenticated`)
check(!(await err(`UPDATE matches SET score = '6:2'`)), '보통 로그인 계정은 예전대로 수정 가능')
await db.exec(`RESET ROLE`)

// 되돌리기
await db.exec(`INSERT INTO auth.users VALUES (gen_random_uuid(), 'v@x', 'viewer_ro')`)
await db.exec(readFileSync(dir + '/050-rollback.sql', 'utf8'))
check((await one(`SELECT prosrc FROM pg_proc WHERE proname = 'rpc_pin_submit_score'`)).prosrc.includes('ORIGINAL-BODY'), '되돌리면 원래 함수가 제 이름으로')
check((await one(`SELECT count(*)::int n FROM pg_proc WHERE proname = '_pin_submit_score_core'`)).n === 0, '되돌리면 core 이름 없음')
check((await one(`SELECT has_function_privilege('anon', 'public.rpc_pin_submit_score(text,uuid,text,uuid)', 'EXECUTE') x`)).x, '되돌린 뒤에도 선수가 부를 수 있음')
check((await one(`SELECT count(*)::int n FROM pg_roles WHERE rolname = 'viewer_ro'`)).n === 0, '되돌리면 역할 삭제')
check((await one(`SELECT role FROM auth.users`)).role === 'authenticated', '되돌리면 보기 전용 계정은 보통 계정으로')
await db.exec(sql)
check((await one(`SELECT count(*)::int n FROM pg_proc WHERE proname IN ('rpc_pin_submit_score','_pin_submit_score_core')`)).n === 2, '되돌린 뒤 다시 적용 가능')
console.log(`\n${pass} 통과 · ${fail} 실패`); process.exit(fail ? 1 : 0)
