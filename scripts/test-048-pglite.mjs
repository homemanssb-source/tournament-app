// 048 오프라인 검증 (PGlite) — 실서버 DB를 건드리지 않음
//   준비: 아무 빈 폴더에서 npm i @electric-sql/pglite@0.2.17 후 이 파일을 그 폴더로 복사
//   실행: node test-048-pglite.mjs <phase2-frontend/scripts/migrations 경로>
//   표는 048 이 쓰는 칸만 흉내 낸 것이고, advance_winner 는 라이브 정의(2026-11-15 사본)와 같은 동작.
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'fs'
const db = new PGlite()
let pass = 0, fail = 0
const check = (ok, label, detail) => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && detail !== undefined ? '  → ' + JSON.stringify(detail) : ''}`) }
const E = '00000000-0000-0000-0000-0000000000e1', D = '00000000-0000-0000-0000-0000000000d1', D2 = '00000000-0000-0000-0000-0000000000d2'
const ADMIN = '00000000-0000-0000-0000-0000000000a1', OPER = '00000000-0000-0000-0000-0000000000a2'
const tid = n => `00000000-0000-0000-0000-0000000001${String(n).padStart(2, '0')}`
const gid = n => `00000000-0000-0000-0000-0000000002${String(n).padStart(2, '0')}`

await db.exec(`
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE TABLE _ctx (uid uuid, role text); INSERT INTO _ctx VALUES (NULL, 'service_role');
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT uid FROM public._ctx $$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT role FROM public._ctx $$;
CREATE TABLE user_profiles (id uuid PRIMARY KEY, role text);
INSERT INTO user_profiles VALUES ('${ADMIN}', 'admin'), ('${OPER}', 'operator');
CREATE TABLE teams (id uuid PRIMARY KEY, event_id uuid, division_id uuid, division_name text, team_name text, group_id uuid);
CREATE TABLE groups (id uuid PRIMARY KEY, event_id uuid, division_id uuid, group_label text, group_num int);
CREATE TABLE group_members (id serial PRIMARY KEY, group_id uuid, team_id uuid REFERENCES teams(id) ON DELETE CASCADE, event_id uuid, division_id uuid, seq int);
CREATE TABLE matches (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), match_num text, event_id uuid, division_id uuid, division_name text,
  stage text, round text, slot int, group_id uuid, team_a_id uuid REFERENCES teams(id), team_b_id uuid REFERENCES teams(id),
  score text, winner_team_id uuid REFERENCES teams(id), status text DEFAULT 'PENDING', court text, court_order int,
  locked_by_participant boolean DEFAULT false, locked_reason text, started_at timestamptz, ended_at timestamptz, updated_at timestamptz);
CREATE TABLE bracket_nodes (match_id uuid PRIMARY KEY, next_match_id uuid, next_slot text, lock boolean DEFAULT false);
CREATE TABLE audit_log (id serial PRIMARY KEY, event_id uuid, action text, record_id uuid, details jsonb);
CREATE SEQUENCE _mn START 1;
CREATE FUNCTION next_match_num(p uuid) RETURNS text LANGUAGE sql AS $$ SELECT 'M-' || lpad(nextval('_mn')::text, 4, '0') $$;
CREATE FUNCTION log_audit(p_event uuid, p_action text, p_actor_type text, p_actor text, p_table text, p_id uuid, p_details jsonb) RETURNS void
  LANGUAGE sql AS $$ INSERT INTO audit_log(event_id, action, record_id, details) VALUES (p_event, p_action, p_id, p_details) $$;
CREATE FUNCTION advance_winner(p_match_id uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_match matches%ROWTYPE; v_bn bracket_nodes%ROWTYPE;
BEGIN
  SELECT * INTO v_match FROM matches WHERE id = p_match_id;
  IF NOT FOUND OR v_match.winner_team_id IS NULL THEN RETURN; END IF;
  IF v_match.stage != 'FINALS' THEN RETURN; END IF;
  SELECT * INTO v_bn FROM bracket_nodes WHERE match_id = p_match_id;
  IF NOT FOUND THEN RETURN; END IF;
  IF v_bn.lock THEN RETURN; END IF;
  IF v_bn.next_match_id IS NULL THEN RETURN; END IF;
  IF v_bn.next_slot = 'A' THEN UPDATE matches SET team_a_id = v_match.winner_team_id, updated_at = now() WHERE id = v_bn.next_match_id;
  ELSIF v_bn.next_slot = 'B' THEN UPDATE matches SET team_b_id = v_match.winner_team_id, updated_at = now() WHERE id = v_bn.next_match_id; END IF;
END $$;
`)
const dir = process.argv[2]
const sql = readFileSync(`${dir}/048-team-withdraw-move.sql`, 'utf8')
await db.exec(sql); await db.exec(sql)   // 두 번 실행해도 됨(멱등)

const q = async (s, p) => (await db.query(s, p)).rows
const tryq = async (s, p) => { try { return { rows: (await db.query(s, p)).rows } } catch (e) { return { error: e.message } } }
const as = async (uid, role) => db.query(`UPDATE _ctx SET uid = $1, role = $2`, [uid, role])
const withdraw = async (t, apply = false, mv = null) => { const r = await tryq(`SELECT rpc_team_withdraw($1, $2, $3) AS j`, [t, apply, mv]); return r.error ? r : r.rows[0].j }
const move = async (t, g, apply = false) => { const r = await tryq(`SELECT rpc_team_move_group($1, $2, $3) AS j`, [t, g, apply]); return r.error ? r : r.rows[0].j }
const snapshot = async () => JSON.stringify([await q(`SELECT * FROM matches ORDER BY id`), await q(`SELECT group_id, team_id, seq FROM group_members ORDER BY id`), await q(`SELECT id, group_id, withdrawn_at FROM teams ORDER BY id`)])
// 조의 구성과 경기가 맞는지: 팀 n → 경기 n(n-1)/2, 쌍이 모두 다르고 모두 조원
const groupOk = async g => {
  const mem = (await q(`SELECT team_id FROM group_members WHERE group_id = $1`, [g])).map(r => r.team_id)
  const ms = await q(`SELECT team_a_id a, team_b_id b FROM matches WHERE group_id = $1 AND stage = 'GROUP'`, [g])
  const pairs = new Set(ms.map(m => [m.a, m.b].sort().join()))
  return { n: mem.length, m: ms.length, ok: ms.length === mem.length * (mem.length - 1) / 2 && pairs.size === ms.length && ms.every(m => mem.includes(m.a) && mem.includes(m.b)) }
}

// ── 준비: 1조 3팀(1,2,3) · 2조 4팀(4,5,6,7) · 3조 3팀(8,9,10) · 다른 부서 조(11,12) ──
let slot = 0
async function seed() {
  await db.exec(`DELETE FROM bracket_nodes; DELETE FROM matches; DELETE FROM group_members; DELETE FROM groups; DELETE FROM teams; DELETE FROM audit_log;`)
  const layout = [[1, D, [1, 2, 3]], [2, D, [4, 5, 6, 7]], [3, D, [8, 9, 10]], [4, D2, [11, 12]]]
  for (const [g, dv, ts] of layout) {
    await db.query(`INSERT INTO groups VALUES ($1, $2, $3, $4, $5)`, [gid(g), E, dv, `${g}조`, g])
    let seq = 0
    for (const t of ts) {
      await db.query(`INSERT INTO teams VALUES ($1, $2, $3, $4, $5, $6)`, [tid(t), E, dv, dv === D ? '검증부' : '다른부', `팀${t}`, gid(g)])
      await db.query(`INSERT INTO group_members(group_id, team_id, event_id, division_id, seq) VALUES ($1, $2, $3, $4, $5)`, [gid(g), tid(t), E, dv, ++seq])
    }
    for (let i = 0; i < ts.length; i++) for (let j = i + 1; j < ts.length; j++)
      await db.query(`INSERT INTO matches(match_num, event_id, division_id, division_name, stage, round, slot, group_id, team_a_id, team_b_id, court, court_order)
        VALUES (next_match_num($1), $1, $2, '검증부', 'GROUP', '조별', $3, $4, $5, $6, '회천-1', $3)`, [E, dv, ++slot, gid(g), tid(ts[i]), tid(ts[j])])
  }
}
const gm = async (a, b) => (await q(`SELECT * FROM matches WHERE stage = 'GROUP' AND ((team_a_id = $1 AND team_b_id = $2) OR (team_a_id = $2 AND team_b_id = $1))`, [tid(a), tid(b)]))[0]
let r, before

// ── A. 대회 전 기권 (3팀 조) ──
await seed(); await as(ADMIN, 'authenticated')
before = await snapshot()
r = await withdraw(tid(3))
check(r.success && r.applied === false && r.remove_from_group && r.group_size === 3 && r.group_size_after === 2 && r.delete.length === 2 && r.walkover.length === 0, 'A1 미리 보기: 1조 3→2팀, 지울 경기 2개', r)
check(r.delete.every(d => d.court === '회천-1' && d.court_order != null && d.opponent.startsWith('팀')), 'A2 미리 보기에 코트·순서·상대가 나옴', r.delete)
check(r.move_candidates.length === 7 && r.move_candidates.every(c => ['2조', '3조'].includes(c.group_label)), 'A3 옮겨 올 후보 = 같은 부서 3팀 이상 조의 팀 7', r.move_candidates.map(c => c.team_name))
check(await snapshot() === before, 'A4 미리 보기는 아무것도 안 바꿈')
r = await withdraw(tid(3), true)
check(r.success && r.applied, 'A5 기권 처리 성공', r)
let g = await groupOk(gid(1)); check(g.n === 2 && g.m === 1 && g.ok, 'A6 1조: 2팀 · 1경기 · 구성 일치', g)
let t = (await q(`SELECT group_id, withdrawn_at FROM teams WHERE id = $1`, [tid(3)]))[0]; check(t.group_id === null && t.withdrawn_at, 'A7 팀은 남고 기권 표시 · 조 없음', t)
check((await q(`SELECT count(*)::int n FROM matches WHERE team_a_id = $1 OR team_b_id = $1`, [tid(3)]))[0].n === 0, 'A8 그 팀 경기는 남지 않음')
check((await q(`SELECT count(*)::int n FROM matches`))[0].n === 11, 'A9 다른 경기는 그대로 (13 → 11)')
check((await q(`SELECT count(*)::int n FROM audit_log WHERE action = 'team_withdraw'`))[0].n === 1, 'A10 기록이 남음')
r = await withdraw(tid(3), true); check(/이미 기권/.test(r.error || ''), 'A11 두 번 기권 → 거절', r)

// ── B. 기권 + 다른 조에서 한 팀 옮겨 오기 ──
await seed()
r = await withdraw(tid(3), false, tid(7))
check(r.move && r.move.from_group === '2조' && r.move.to_group === '1조' && r.move.removed.length === 3 && r.move.created.length === 2, 'B1 미리 보기: 팀7 2조→1조, 없어질 3경기·새 2경기', r.move)
before = await snapshot(); await withdraw(tid(3), false, tid(7)); check(await snapshot() === before, 'B2 옮기기 미리 보기도 아무것도 안 바꿈')
r = await withdraw(tid(3), true, tid(7)); check(r.success && r.move, 'B3 기권 + 옮기기 성공', r)
g = await groupOk(gid(1)); check(g.n === 3 && g.m === 3 && g.ok, 'B4 1조: 3팀 · 3경기 · 구성 일치', g)
g = await groupOk(gid(2)); check(g.n === 3 && g.m === 3 && g.ok, 'B5 2조: 3팀 · 3경기 · 구성 일치', g)
let ms = await q(`SELECT slot, team_a_id, team_b_id, court FROM matches WHERE group_id = $1 ORDER BY slot`, [gid(1)])
check(ms[0].team_a_id === tid(1) && ms[0].team_b_id === tid(2) && ms[1].team_b_id === tid(7) && ms[2].team_b_id === tid(7), 'B6 1조 순서: 1v2 → 1v새팀 → 2v새팀 (3팀 조 규칙 순서)', ms)
check(ms[1].court === null && ms[2].court === null, 'B7 새 경기는 코트가 비어 있음')
check((await q(`SELECT seq, group_id FROM group_members WHERE team_id = $1`, [tid(7)]))[0].seq === 3 && (await q(`SELECT group_id FROM teams WHERE id = $1`, [tid(7)]))[0].group_id === gid(1), 'B8 옮긴 팀: 1조 3번')
check(new Set((await q(`SELECT match_num FROM matches`)).map(x => x.match_num)).size === (await q(`SELECT count(*)::int n FROM matches`))[0].n, 'B9 경기 번호 중복 없음')

// ── C. 조 이동만 ──
await seed()
r = await move(tid(4), gid(3)); check(r.success && !r.applied && r.removed.length === 3 && r.created.length === 3 && r.from_left === 3 && r.to_size === 4, 'C1 미리 보기: 팀4 2조→3조', r)
r = await move(tid(4), gid(3), true); check(r.success && r.applied, 'C2 조 이동 성공', r)
g = await groupOk(gid(2)); const g3 = await groupOk(gid(3)); check(g.n === 3 && g.ok && g3.n === 4 && g3.m === 6 && g3.ok, 'C3 2조 3팀·3조 4팀 모두 구성 일치', [g, g3])
r = await move(tid(4), gid(3), true); check(/이미 그 조/.test(r.error || ''), 'C4 같은 조로 → 거절', r)
r = await move(tid(4), gid(4), true); check(/같은 부서/.test(r.error || ''), 'C5 다른 부서 조로 → 거절', r)
r = await move(tid(11), gid(1), true); check(/같은 부서/.test(r.error || ''), 'C6 다른 부서 팀 → 거절', r)
await db.query(`UPDATE teams SET division_id = $2 WHERE id = $1`, [tid(11), D])   // (가정) 같은 부서라면
r = await move(tid(11), gid(1), true); check(/한 팀만 남습니다/.test(r.error || ''), 'C7 옮기면 옛 조에 한 팀만 남음 → 거절', r)
await seed()
await db.query(`UPDATE matches SET status = 'FINISHED', score = '6:3', winner_team_id = team_a_id WHERE id = $1`, [(await gm(8, 9)).id])
r = await move(tid(4), gid(3), true); check(/이미 경기가 시작된 조/.test(r.error || ''), 'C8 받는 조가 시작됨 → 거절', r)
r = await move(tid(8), gid(2), true); check(/이미 경기가 시작된 조/.test(r.error || ''), 'C9 떠나는 조가 시작됨 → 거절', r)
r = await withdraw(tid(3)); check(r.move_candidates.every(c => c.group_label === '2조') && r.move_candidates.length === 4, 'C10 시작된 3조 팀은 후보에서 빠짐', r.move_candidates?.map(c => c.team_name))
await db.query(`UPDATE matches SET status = 'IN_PROGRESS' WHERE id = $1`, [(await gm(1, 2)).id])
r = await withdraw(tid(3)); check(r.remove_from_group && r.move_candidates.length === 0, 'C11 내 조가 시작됐으면 옮겨 올 후보 없음', r.move_candidates)

// ── D. 당일 기권 (이미 경기를 한 팀) ──
await seed()
await db.query(`UPDATE matches SET status = 'FINISHED', score = '6:2', winner_team_id = $2, ended_at = now() WHERE id = $1`, [(await gm(4, 5)).id, tid(4)])
// 본선: F1 = 팀4 vs 팀8 (승자 → F3 A), F2 = 팀4 vs 미정 (가상의 다른 자리)
const F1 = '00000000-0000-0000-0000-0000000003f1', F2 = '00000000-0000-0000-0000-0000000003f2', F3 = '00000000-0000-0000-0000-0000000003f3'
await db.query(`INSERT INTO matches(id, match_num, event_id, division_id, stage, round, slot, team_a_id, team_b_id) VALUES
  ($1, 'F-1', $4, $5, 'FINALS', '4강', 901, $6, $7), ($2, 'F-2', $4, $5, 'FINALS', '4강', 902, $6, NULL), ($3, 'F-3', $4, $5, 'FINALS', '결승', 903, NULL, NULL)`, [F1, F2, F3, E, D, tid(4), tid(8)])
await db.query(`INSERT INTO bracket_nodes VALUES ($1, $2, 'A', false)`, [F1, F3])
r = await withdraw(tid(4))
check(r.played && !r.remove_from_group && r.delete.length === 0 && r.walkover.length === 3 && r.later.length === 1 && r.move_candidates.length === 0, 'D1 미리 보기: 조에 남음 · w.o 3경기 · 상대 미정 1경기', r)
r = await withdraw(tid(4), false, tid(8)); check(/조 이동을 함께 할 수 없습니다/.test(r.error || ''), 'D2 경기를 한 팀 기권 + 옮기기 → 거절', r)
r = await withdraw(tid(4), true); check(r.success && r.walkover.length === 3 && r.later.length === 1, 'D3 기권 처리 성공', r)
g = await groupOk(gid(2)); check(g.n === 4 && g.m === 6 && g.ok, 'D4 2조는 4팀·6경기 그대로 (끝난 결과 유지)', g)
let m = await gm(4, 5); check(m.score === '6:2' && m.winner_team_id === tid(4), 'D5 이미 끝난 경기 점수는 그대로', m)
ms = await q(`SELECT score, status, winner_team_id, team_a_id, team_b_id, ended_at FROM matches WHERE stage = 'GROUP' AND (team_a_id = $1 OR team_b_id = $1) AND score = 'w.o'`, [tid(4)])
check(ms.length === 2 && ms.every(x => x.status === 'FINISHED' && x.winner_team_id !== tid(4) && [x.team_a_id, x.team_b_id].includes(x.winner_team_id) && x.ended_at), 'D6 남은 조 경기 2개: 상대 승 w.o · 종료', ms)
m = (await q(`SELECT * FROM matches WHERE id = $1`, [F1]))[0]; check(m.score === 'w.o' && m.winner_team_id === tid(8) && m.status === 'FINISHED', 'D7 본선 경기: 상대(팀8) 승 w.o', m)
m = (await q(`SELECT * FROM matches WHERE id = $1`, [F3]))[0]; check(m.team_a_id === tid(8), 'D8 상대가 다음 라운드로 올라감', m)
m = (await q(`SELECT * FROM matches WHERE id = $1`, [F2]))[0]; check(m.status === 'PENDING' && m.score === null && m.team_a_id === tid(4), 'D9 상대 미정 경기는 건드리지 않음', m)
check((await q(`SELECT withdrawn_at FROM teams WHERE id = $1`, [tid(4)]))[0].withdrawn_at, 'D10 기권 표시')
// 진행 중 경기만 있는 팀도 "경기를 한 팀"
await seed(); await db.query(`UPDATE matches SET status = 'IN_PROGRESS', started_at = now() WHERE id = $1`, [(await gm(1, 2)).id])
r = await withdraw(tid(1), true); check(r.success && r.played && !r.remove_from_group && r.walkover.length === 2, 'D11 진행 중이던 팀: 진행 중 + 남은 경기 모두 w.o', r)
check((await q(`SELECT count(*)::int n FROM matches WHERE group_id = $1 AND status = 'FINISHED'`, [gid(1)]))[0].n === 2, 'D12 1조: 2경기 종료, 1경기 남음')
// 부전승만 있는 팀은 "안 한 팀"
await seed(); await db.query(`INSERT INTO matches(match_num, event_id, division_id, stage, round, slot, team_a_id, score, status, winner_team_id) VALUES ('B-1', $1, $2, 'FINALS', '8강', 950, $3, 'BYE', 'FINISHED', $3)`, [E, D, tid(9)])
r = await withdraw(tid(9)); check(r.played === false && r.remove_from_group, 'D13 부전승만 있는 팀은 경기를 안 한 팀으로 봄', r)

// ── E. 기권 취소 ──
await seed(); await withdraw(tid(3), true)
r = await tryq(`SELECT rpc_team_withdraw_cancel($1) j`, [tid(3)]); check(!r.error && (await q(`SELECT withdrawn_at FROM teams WHERE id = $1`, [tid(3)]))[0].withdrawn_at === null, 'E1 경기 없는 팀: 기권 취소 됨', r)
r = await move(tid(3), gid(1), true); g = await groupOk(gid(1)); check(r.success && g.n === 3 && g.m === 3 && g.ok, 'E2 취소 뒤 [조 이동]으로 1조에 다시 넣기 → 3팀·3경기', [r, g])
await db.query(`UPDATE matches SET status = 'FINISHED', score = '6:1', winner_team_id = team_a_id WHERE id = $1`, [(await gm(5, 6)).id]); await withdraw(tid(5), true)
r = await tryq(`SELECT rpc_team_withdraw_cancel($1) j`, [tid(5)]); check(/기권으로 끝난 경기/.test(r.error || ''), 'E3 w.o 경기가 있는 팀: 취소 거절', r)
r = await tryq(`SELECT rpc_team_withdraw_cancel($1) j`, [tid(6)]); check(/기권 처리된 팀이 아닙니다/.test(r.error || ''), 'E4 기권이 아닌 팀: 취소 거절', r)
r = await move(tid(5), gid(3), true); check(/기권 처리된 팀/.test(r.error || ''), 'E5 기권 팀은 조 이동 불가', r)

// ── F. 권한 ──
await seed()
await as(OPER, 'authenticated'); r = await withdraw(tid(3), true); check(/메인 관리자만/.test(r.error || ''), 'F1 보조운영자 → 거절', r)
r = await move(tid(4), gid(3), true); check(/메인 관리자만/.test(r.error || ''), 'F2 보조운영자 조 이동 → 거절', r)
r = await withdraw(tid(3)); check(/메인 관리자만/.test(r.error || ''), 'F3 보조운영자는 미리 보기도 거절', r)
await as(null, 'anon'); r = await withdraw(tid(3), true); check(/메인 관리자만/.test(r.error || ''), 'F4 로그인 없음 → 거절', r)
await as(null, 'service_role'); r = await withdraw(tid(3)); check(r.success, 'F5 service_role(검증 스크립트) → 통과', r)
const priv = async (role, sig) => (await q(`SELECT has_function_privilege($1, $2, 'EXECUTE') ok`, [role, sig]))[0].ok
check(!(await priv('anon', 'rpc_team_withdraw(uuid, boolean, uuid)')) && !(await priv('anon', 'rpc_team_move_group(uuid, uuid, boolean)')) && !(await priv('anon', 'rpc_team_withdraw_cancel(uuid)')), 'F6 anon 은 세 함수를 부를 수 없음')
check(!(await priv('authenticated', '_team_move_group(uuid, uuid, boolean, uuid)')) && !(await priv('anon', '_team_move_group(uuid, uuid, boolean, uuid)')), 'F7 내부 함수는 화면에서 직접 못 부름')
check(await priv('authenticated', 'rpc_team_withdraw(uuid, boolean, uuid)'), 'F8 로그인 사용자는 호출 가능 (안에서 관리자 확인)')

// ── G. 되돌리기 ──
await db.exec(readFileSync(`${dir}/048-rollback.sql`, 'utf8'))
r = await withdraw(tid(3)); check(!!r.error, 'G1 되돌리기 후 함수 없음', r)
check((await tryq(`SELECT withdrawn_at FROM teams LIMIT 1`)).rows, 'G2 기권 표시 칸은 남음')

console.log(`\n${pass} pass / ${fail} fail`)
process.exit(fail ? 1 : 0)
