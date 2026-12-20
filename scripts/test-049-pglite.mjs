// 049 오프라인 검증 (PGlite) — 실서버 DB를 건드리지 않음
//   준비: 아무 빈 폴더에서 npm i @electric-sql/pglite@0.2.17 후 이 파일을 그 폴더로 복사
//   실행: node test-049-pglite.mjs <phase2-frontend/scripts/migrations 경로>
//   표는 049 가 쓰는 칸만 흉내 낸 것. rpc_calculate_tie_result 는 035 의 규칙(예선=복식 전부 끝나면 종료,
//   본선=과반이면 종료 후 다음 라운드)만 옮긴 축약판 — 실서버 트리거와의 동작은 sim-049-live.mjs 로 확인.
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'fs'
const db = new PGlite()
let pass = 0, fail = 0
const check = (ok, label, detail) => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && detail !== undefined ? '  → ' + JSON.stringify(detail) : ''}`) }
const E = '00000000-0000-0000-0000-0000000000e1', D = '00000000-0000-0000-0000-0000000000d1', D2 = '00000000-0000-0000-0000-0000000000d2', DL = '00000000-0000-0000-0000-0000000000d3'
const ADMIN = '00000000-0000-0000-0000-0000000000a1', OPER = '00000000-0000-0000-0000-0000000000a2'
const cid = n => `00000000-0000-0000-0000-0000000001${String(n).padStart(2, '0')}`
const gid = n => `00000000-0000-0000-0000-0000000002${String(n).padStart(2, '0')}`

await db.exec(`
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE TABLE _ctx (uid uuid, role text); INSERT INTO _ctx VALUES (NULL, 'service_role');
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT uid FROM public._ctx $$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT role FROM public._ctx $$;
CREATE TABLE user_profiles (id uuid PRIMARY KEY, role text);
INSERT INTO user_profiles VALUES ('${ADMIN}', 'admin'), ('${OPER}', 'operator');
CREATE FUNCTION _dash_require_admin() RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
  IF COALESCE(auth.role(), '') = 'service_role' THEN RETURN; END IF;
  IF auth.uid() IS NULL OR NOT EXISTS (SELECT 1 FROM user_profiles up WHERE up.id = auth.uid() AND up.role = 'admin') THEN
    RAISE EXCEPTION '메인 관리자만 할 수 있습니다.'; END IF;
END $$;
CREATE TABLE clubs (id uuid PRIMARY KEY, event_id uuid, division_id uuid, name text);
CREATE TABLE groups (id uuid PRIMARY KEY, event_id uuid, division_id uuid, group_label text, group_num int);
CREATE TABLE team_standings (id serial PRIMARY KEY, event_id uuid, group_id uuid, club_id uuid REFERENCES clubs(id), played int DEFAULT 0, won int DEFAULT 0);
CREATE TABLE ties (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event_id uuid, division_id uuid, group_id uuid, round text, tie_order int,
  club_a_id uuid REFERENCES clubs(id), club_b_id uuid REFERENCES clubs(id), rubber_count int DEFAULT 3,
  club_a_lineup_submitted boolean DEFAULT false, club_b_lineup_submitted boolean DEFAULT false,
  winning_club_id uuid, club_a_rubbers_won int DEFAULT 0, club_b_rubbers_won int DEFAULT 0, status text DEFAULT 'pending', is_bye boolean DEFAULT false,
  court_number numeric, court_order int);
CREATE TABLE tie_rubbers (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tie_id uuid REFERENCES ties(id), rubber_number int, rubber_type text, status text DEFAULT 'pending',
  pin_code text, is_walkover boolean DEFAULT false, winning_club_id uuid, set1_a int, set1_b int, set2_a int, set2_b int, set3_a int, set3_b int,
  sets_won_a int DEFAULT 0, sets_won_b int DEFAULT 0, UNIQUE (tie_id, rubber_number));
CREATE TABLE team_lineups (id serial PRIMARY KEY, tie_id uuid REFERENCES ties(id), club_id uuid, rubber_number int);
CREATE TABLE tie_next (tie_id uuid PRIMARY KEY, next_tie_id uuid, slot text);
CREATE TABLE audit_log (id serial PRIMARY KEY, event_id uuid, action text, record_id uuid, details jsonb);
CREATE FUNCTION log_audit(p_event uuid, p_action text, p_actor_type text, p_actor text, p_table text, p_id uuid, p_details jsonb) RETURNS void
  LANGUAGE sql AS $$ INSERT INTO audit_log(event_id, action, record_id, details) VALUES (p_event, p_action, p_id, p_details) $$;
CREATE FUNCTION fn_team_rubber_count(p_event uuid, p_division uuid) RETURNS int LANGUAGE sql AS $$ SELECT CASE WHEN p_division = '${D2}' THEN 5 ELSE 3 END $$;
CREATE FUNCTION rpc_calculate_tie_result(p_tie_id uuid) RETURNS json LANGUAGE plpgsql AS $$
DECLARE v_tie ties%ROWTYPE; a int; b int; c int; w uuid; nx tie_next%ROWTYPE;
BEGIN
  SELECT * INTO v_tie FROM ties WHERE id = p_tie_id;
  SELECT count(*) FILTER (WHERE winning_club_id = v_tie.club_a_id), count(*) FILTER (WHERE winning_club_id = v_tie.club_b_id), count(*) FILTER (WHERE status = 'completed')
    INTO a, b, c FROM tie_rubbers WHERE tie_id = p_tie_id;
  UPDATE ties SET club_a_rubbers_won = a, club_b_rubbers_won = b WHERE id = p_tie_id;
  IF a >= v_tie.rubber_count / 2 + 1 THEN w := v_tie.club_a_id; ELSIF b >= v_tie.rubber_count / 2 + 1 THEN w := v_tie.club_b_id; END IF;
  IF COALESCE(v_tie.round, 'group') IN ('group', 'full_league') THEN
    IF c >= v_tie.rubber_count THEN UPDATE ties SET winning_club_id = w, status = 'completed' WHERE id = p_tie_id; END IF;
  ELSIF w IS NOT NULL THEN
    UPDATE ties SET winning_club_id = w, status = 'completed' WHERE id = p_tie_id;
    SELECT * INTO nx FROM tie_next WHERE tie_id = p_tie_id;
    IF FOUND THEN
      IF nx.slot = 'A' THEN UPDATE ties SET club_a_id = w WHERE id = nx.next_tie_id; ELSE UPDATE ties SET club_b_id = w WHERE id = nx.next_tie_id; END IF;
    END IF;
  END IF;
  RETURN json_build_object('success', true);
END $$;
`)
const dir = process.argv[2]
const sql = readFileSync(`${dir}/049-club-withdraw-move.sql`, 'utf8')
await db.exec(sql); await db.exec(sql)   // 두 번 실행해도 됨(멱등)

const q = async (s, p) => (await db.query(s, p)).rows
const tryq = async (s, p) => { try { return { rows: (await db.query(s, p)).rows } } catch (e) { return { error: e.message } } }
const as = async (uid, role) => db.query(`UPDATE _ctx SET uid = $1, role = $2`, [uid, role])
const withdraw = async (c, apply = false, mv = null) => { const r = await tryq(`SELECT rpc_club_withdraw($1, $2, $3) AS j`, [c, apply, mv]); return r.error ? r : r.rows[0].j }
const move = async (c, g, apply = false) => { const r = await tryq(`SELECT rpc_club_move_group($1, $2, $3) AS j`, [c, g, apply]); return r.error ? r : r.rows[0].j }
const snapshot = async () => JSON.stringify([await q(`SELECT * FROM ties ORDER BY id`), await q(`SELECT * FROM tie_rubbers ORDER BY id`), await q(`SELECT group_id, club_id FROM team_standings ORDER BY id`), await q(`SELECT id, withdrawn_at FROM clubs ORDER BY id`), await q(`SELECT * FROM team_lineups ORDER BY id`)])
// 조의 구성과 대전이 맞는지: 클럽 n → 대전 n(n-1)/2, 쌍이 모두 다르고 모두 조원, 대전마다 복식 칸 = rubber_count
const groupOk = async g => {
  const mem = (await q(`SELECT club_id FROM team_standings WHERE group_id = $1`, [g])).map(r => r.club_id)
  const ts = await q(`SELECT id, club_a_id a, club_b_id b, rubber_count rc, tie_order o, (SELECT count(*)::int FROM tie_rubbers r WHERE r.tie_id = ties.id) rn FROM ties WHERE group_id = $1 AND round = 'group'`, [g])
  const pairs = new Set(ts.map(m => [m.a, m.b].sort().join()))
  return { n: mem.length, m: ts.length, ok: ts.length === mem.length * (mem.length - 1) / 2 && pairs.size === ts.length && ts.every(m => mem.includes(m.a) && mem.includes(m.b) && m.rn === m.rc) && new Set(ts.map(t => t.o)).size === ts.length }
}
const mkTie = async (round, a, b, g = null, dv = D, extra = {}) => {
  const id = (await q(`INSERT INTO ties(event_id, division_id, group_id, round, tie_order, club_a_id, club_b_id, rubber_count, status, is_bye)
    VALUES ($1, $2, $3, $4, (SELECT COALESCE(MAX(tie_order), 0) + 1 FROM ties WHERE group_id IS NOT DISTINCT FROM $3 AND round = $4), $5, $6, $7, $8, $9) RETURNING id`,
    [E, dv, g, round, a, b, dv === D2 ? 5 : 3, extra.status || 'pending', !!extra.bye]))[0].id
  if (!extra.noRubbers) await db.query(`SELECT _club_make_rubbers($1)`, [id])
  return id
}
const tieOf = async (a, b) => (await q(`SELECT * FROM ties WHERE (club_a_id = $1 AND club_b_id = $2) OR (club_a_id = $2 AND club_b_id = $1)`, [a, b]))[0]
const playTie = async (id, winner) => { await db.query(`UPDATE tie_rubbers SET status = 'completed', winning_club_id = $2, set1_a = 6, set1_b = 3 WHERE tie_id = $1`, [id, winner]); await db.query(`SELECT rpc_calculate_tie_result($1)`, [id]) }

// ── 준비: A조 3클럽(1,2,3) · B조 4클럽(4,5,6,7) · C조 3클럽(8,9,10) · 다른 부서 조(11,12) · 풀리그 부서(13,14,15) · 조 없는 클럽 16 ──
async function seed() {
  await db.exec(`DELETE FROM tie_next; DELETE FROM team_lineups; DELETE FROM tie_rubbers; DELETE FROM ties; DELETE FROM team_standings; DELETE FROM groups; DELETE FROM clubs; DELETE FROM audit_log;`)
  const layout = [[1, D, [1, 2, 3]], [2, D, [4, 5, 6, 7]], [3, D, [8, 9, 10]], [4, D2, [11, 12]]]
  for (const [g, dv, cs] of layout) {
    await db.query(`INSERT INTO groups VALUES ($1, $2, $3, $4, $5)`, [gid(g), E, dv, `${'ABCD'[g - 1]}조`, g])
    for (const c of cs) { await db.query(`INSERT INTO clubs VALUES ($1, $2, $3, $4)`, [cid(c), E, dv, `클럽${String(c).padStart(2, '0')}`]); await db.query(`INSERT INTO team_standings(event_id, group_id, club_id) VALUES ($1, $2, $3)`, [E, gid(g), cid(c)]) }
    for (let i = 0; i < cs.length; i++) for (let j = i + 1; j < cs.length; j++) await mkTie('group', cid(cs[i]), cid(cs[j]), gid(g), dv)
  }
  for (const c of [13, 14, 15]) { await db.query(`INSERT INTO clubs VALUES ($1, $2, $3, $4)`, [cid(c), E, DL, `클럽${c}`]); await db.query(`INSERT INTO team_standings(event_id, group_id, club_id) VALUES ($1, NULL, $2)`, [E, cid(c)]) }
  for (const [a, b] of [[13, 14], [13, 15], [14, 15]]) await mkTie('full_league', cid(a), cid(b), null, DL)
  await db.query(`INSERT INTO clubs VALUES ($1, $2, $3, $4)`, [cid(16), E, D, '클럽16'])
}

// ── A. 대회 전 불참 (3클럽 조) ──
await seed()
await db.query(`UPDATE ties SET court_number = 3, court_order = 2, club_a_lineup_submitted = true WHERE id = $1`, [(await tieOf(cid(1), cid(2))).id])
await db.query(`INSERT INTO team_lineups(tie_id, club_id, rubber_number) VALUES ($1, $2, 1)`, [(await tieOf(cid(1), cid(2))).id, cid(1)])
let before = await snapshot()
let p = await withdraw(cid(1))
check(p.success && p.applied === false && p.played === false && p.remove_from_group === true, 'A1 미리 보기: 안 뛴 클럽 → 조에서 빠짐', p)
check(p.delete.length === 2 && p.walkover.length === 0 && p.later.length === 0, 'A2 미리 보기: 없어질 대전 2', p)
check(p.delete.some(d => d.court === 3 && d.court_order === 2 && d.lineup === true && d.opponent === '클럽02'), 'A3 미리 보기에 코트·순서·오더 제출 여부·상대', p.delete)
check(p.group_label === 'A조' && p.group_size === 3 && p.group_size_after === 2 && p.is_league === false, 'A4 A조 3 → 2', p)
check(p.move_candidates.length === 7 && p.move_candidates.every(c => ['B조', 'C조'].includes(c.group_label)), 'A5 옮겨 올 후보 = 같은 부서 다른 조 7클럽', p.move_candidates)
check(await snapshot() === before, 'A6 미리 보기는 아무것도 안 바꿈')
let r = await withdraw(cid(1), true)
check(r.applied === true, 'A7 불참 처리', r)
check((await q(`SELECT count(*)::int n FROM ties WHERE club_a_id = $1 OR club_b_id = $1`, [cid(1)]))[0].n === 0, 'A8 그 클럽 대전 없음')
check((await q(`SELECT count(*)::int n FROM tie_rubbers r WHERE NOT EXISTS (SELECT 1 FROM ties t WHERE t.id = r.tie_id)`))[0].n === 0 && (await q(`SELECT count(*)::int n FROM team_lineups`))[0].n === 0, 'A9 복식 칸·오더도 같이 지워짐')
check((await q(`SELECT withdrawn_at IS NOT NULL w FROM clubs WHERE id = $1`, [cid(1)]))[0].w && (await q(`SELECT count(*)::int n FROM team_standings WHERE club_id = $1`, [cid(1)]))[0].n === 0, 'A10 클럽은 남고 불참 표시 · 조에서 빠짐')
let g = await groupOk(gid(1)); check(g.ok && g.n === 2 && g.m === 1, 'A11 A조 2클럽 · 대전 1', g)
check((await groupOk(gid(2))).ok && (await groupOk(gid(3))).ok, 'A12 다른 조 그대로')
check((await q(`SELECT count(*)::int n FROM audit_log WHERE action = 'club_withdraw'`))[0].n === 1, 'A13 기록 남음')
check(/이미 불참/.test((await withdraw(cid(1), true)).error || ''), 'A14 두 번 불참 거절')

// ── B. 불참 + 다른 조에서 한 클럽 옮겨 오기 ──
await seed()
p = await withdraw(cid(1), false, cid(4))
check(p.move && p.move.from_group === 'B조' && p.move.to_group === 'A조' && p.move.removed.length === 3 && p.move.created.length === 2 && p.move.from_left === 3 && p.move.to_size === 3, 'B1 미리 보기: B조 대전 3 삭제 · A조 새 대전 2 · 상대에 불참 클럽 없음', p.move)
check(!p.move.created.some(c => c.opponent === '클럽01'), 'B2 새 대전 상대에 불참 클럽 없음')
r = await withdraw(cid(1), true, cid(4))
check(r.applied === true && r.move, 'B3 불참 + 옮겨 오기 처리', r)
g = await groupOk(gid(1)); check(g.ok && g.n === 3 && g.m === 3, 'B4 A조 다시 3클럽 · 대전 3 · 복식 칸 맞음', g)
g = await groupOk(gid(2)); check(g.ok && g.n === 3 && g.m === 3, 'B5 B조 3클럽 · 대전 3', g)
check(/한 클럽만 남/.test((await withdraw(cid(8), false, cid(2))).error || '') === false, 'B6 3클럽 조에서 옮겨 오기는 가능(2 남음)')
check(/같은 부서/.test((await withdraw(cid(8), false, cid(11))).error || ''), 'B7 다른 부서 클럽 옮겨 오기 거절')
check(/옮길 수는 없/.test((await withdraw(cid(8), false, cid(8))).error || ''), 'B8 자기 자신 옮겨 오기 거절')

// ── C. 조 이동만 ──
await seed()
before = await snapshot()
p = await move(cid(4), gid(1))
check(p.success && p.applied === false && p.removed.length === 3 && p.created.length === 3 && p.to_size === 4 && await snapshot() === before, 'C1 미리 보기(바꾸지 않음)', p)
r = await move(cid(4), gid(1), true)
g = await groupOk(gid(1)); check(r.applied && g.ok && g.n === 4 && g.m === 6, 'C2 A조 4클럽 · 대전 6', g)
g = await groupOk(gid(2)); check(g.ok && g.n === 3, 'C3 B조 3클럽', g)
await move(cid(5), gid(1), true)
check(/한 클럽만 남/.test((await move(cid(6), gid(1), true)).error || ''), 'C4 옛 조에 한 클럽만 남으면 거절')
check(/이미 그 조/.test((await move(cid(1), gid(1), true)).error || ''), 'C5 같은 조로 이동 거절')
check(/같은 부서/.test((await move(cid(1), gid(4), true)).error || ''), 'C6 다른 부서 조 거절')
check(/같은 부서|풀리그/.test((await move(cid(13), gid(1), true)).error || ''), 'C7 풀리그 부서 클럽 조 이동 거절 (그 부서에는 조가 없음)')
r = await move(cid(16), gid(3), true)
g = await groupOk(gid(3)); check(r.applied && r.from_group === null && g.ok && g.n === 4 && g.m === 6, 'C8 조 없는 클럽을 조에 넣기', g)
await seed()
await playTie((await tieOf(cid(8), cid(9))).id, cid(8))
check(/시작된 조/.test((await move(cid(4), gid(3), true)).error || '') && /시작된 조/.test((await move(cid(10), gid(1), true)).error || ''), 'C9 시작된 조로/에서 이동 거절')
await db.query(`UPDATE ties SET status = 'lineup_phase' WHERE id = $1`, [(await tieOf(cid(1), cid(2))).id])
check(/시작된 조/.test((await move(cid(4), gid(1), true)).error || ''), 'C10 상태가 대기가 아닌 대전이 있어도 거절')
await seed()
await mkTie('quarter', cid(4), null, null, D, { noRubbers: true })
check(/본선 대진/.test((await move(cid(4), gid(1), true)).error || ''), 'C11 본선에 들어간 클럽 이동 거절')
g = await (async () => { await seed(); await move(cid(11), gid(4), false); const t = await mkTie('group', cid(11), cid(12), gid(4), D2); return (await q(`SELECT count(*)::int n FROM tie_rubbers WHERE tie_id = $1`, [t]))[0].n })()
check(g === 5, 'C12 5복식 부서는 복식 칸 5개', g)

// ── D. 당일 불참 (이미 대전을 한 클럽) ──
await seed()
await playTie((await tieOf(cid(4), cid(5))).id, cid(5))
// 본선: Q1 = 클럽4 vs 클럽8 (승자 → S1 A, 복식 칸 없음) · Q2 = 클럽4 vs 미정
const Q1 = await mkTie('quarter', cid(4), cid(8), null, D, { noRubbers: true }), Q2 = await mkTie('quarter', cid(4), null, null, D, { noRubbers: true }), S1 = await mkTie('semi', null, null, null, D, { noRubbers: true })
await db.query(`INSERT INTO tie_next VALUES ($1, $2, 'A')`, [Q1, S1])
// 클럽4 vs 클럽6 은 복식 1개만 끝난 진행 중
const t46 = await tieOf(cid(4), cid(6))
await db.query(`UPDATE tie_rubbers SET status = 'completed', winning_club_id = $2, set1_a = 6, set1_b = 4 WHERE tie_id = $1 AND rubber_number = 1`, [t46.id, cid(4)])
p = await withdraw(cid(4))
check(p.played === true && p.remove_from_group === false && p.delete.length === 0 && p.walkover.length === 3 && p.later.length === 1 && p.move_candidates.length === 0, 'D1 미리 보기: 조에 남음 · 상대 승 3(예선 2 + 본선 1) · 미정 1', p)
check(/함께 할 수 없/.test((await withdraw(cid(4), false, cid(8))).error || ''), 'D2 뛴 클럽 불참에 옮겨 오기 거절')
r = await withdraw(cid(4), true)
check(r.applied && r.walkover.length === 3 && r.later.length === 1, 'D3 처리', r)
let t = await tieOf(cid(4), cid(5)); check(t.winning_club_id === cid(5) && (await q(`SELECT count(*)::int n FROM tie_rubbers WHERE tie_id = $1 AND is_walkover`, [t.id]))[0].n === 0, 'D4 끝난 대전은 그대로')
t = (await q(`SELECT * FROM ties WHERE id = $1`, [t46.id]))[0]
let rb = await q(`SELECT rubber_number n, is_walkover wo, winning_club_id w, set1_a a, set1_b b FROM tie_rubbers WHERE tie_id = $1 ORDER BY 1`, [t46.id])
check(t.status === 'completed' && t.winning_club_id === cid(6) && rb[0].wo === false && rb[0].w === cid(4) && rb[0].a === 6 && rb[0].b === 4 && rb[1].wo && rb[2].wo && rb[1].w === cid(6), 'D5 진행 중 대전: 끝난 복식 유지 · 남은 복식만 상대 승 w.o → 상대 2:1 승', { t: t.status, rb })
t = await tieOf(cid(4), cid(7)); rb = await q(`SELECT is_walkover wo, set1_a a, set1_b b, sets_won_a sa, sets_won_b sb FROM tie_rubbers WHERE tie_id = $1`, [t.id])
check(t.status === 'completed' && t.winning_club_id === cid(7) && rb.length === 3 && rb.every(x => x.wo && x.a === 0 && x.b === 6 && x.sa === 0 && x.sb === 1), 'D6 대기 예선: 복식 3개 모두 0:6 w.o', rb)
t = (await q(`SELECT * FROM ties WHERE id = $1`, [Q1]))[0]
check(t.status === 'completed' && t.winning_club_id === cid(8) && (await q(`SELECT count(*)::int n FROM tie_rubbers WHERE tie_id = $1 AND is_walkover`, [Q1]))[0].n === 3, 'D7 본선: 복식 칸이 없던 대전도 w.o 로 끝남')
check((await q(`SELECT club_a_id a FROM ties WHERE id = $1`, [S1]))[0].a === cid(8), 'D8 상대가 다음 라운드로 올라감')
t = (await q(`SELECT * FROM ties WHERE id = $1`, [Q2]))[0]; check(t.status === 'pending' && t.winning_club_id === null, 'D9 상대 미정 대전은 그대로')
check((await q(`SELECT count(*)::int n FROM team_standings WHERE club_id = $1`, [cid(4)]))[0].n === 1 && (await q(`SELECT withdrawn_at IS NOT NULL w FROM clubs WHERE id = $1`, [cid(4)]))[0].w, 'D10 조에 남고 불참 표시')
// 부전승 자리만 있는 클럽은 "안 한 클럽"
await seed(); await mkTie('round_of_16', cid(1), null, null, D, { status: 'bye', bye: true, noRubbers: true })
p = await withdraw(cid(1)); check(p.played === false && p.remove_from_group === true && p.later.length === 0, 'D11 부전승 자리만 있으면 안 한 클럽 · 부전승 대전은 건드리지 않음', p)

// ── E. 풀리그 부서 ──
await seed()
p = await withdraw(cid(13))
check(p.is_league === true && p.group_label === '풀리그' && p.group_size === 3 && p.group_size_after === 2 && p.delete.length === 2 && p.move_candidates.length === 0, 'E1 미리 보기: 풀리그 대전 2 삭제 · 옮겨 오기 없음', p)
check(/함께 할 수 없/.test((await withdraw(cid(13), false, cid(1))).error || ''), 'E2 풀리그 불참에 옮겨 오기 거절')
r = await withdraw(cid(13), true)
check(r.applied && (await q(`SELECT count(*)::int n FROM ties WHERE round = 'full_league'`))[0].n === 1 && (await q(`SELECT count(*)::int n FROM team_standings WHERE group_id IS NULL`))[0].n === 2, 'E3 풀리그 대전 1 · 순위표 2클럽')
await seed(); await playTie((await tieOf(cid(13), cid(14))).id, cid(13))
r = await withdraw(cid(13), true)
t = await tieOf(cid(13), cid(15)); check(r.remove_from_group === false && t.status === 'completed' && t.winning_club_id === cid(15), 'E4 뛴 풀리그 클럽: 남은 대전 상대 승')
// 조 없는 클럽
p = await withdraw(cid(16)); r = await withdraw(cid(16), true)
check(p.placed === false && p.delete.length === 0 && r.applied, 'E5 조 없는 클럽 불참 = 표시만')

// ── F. 불참 취소 ──
check((await tryq(`SELECT rpc_club_withdraw_cancel($1) j`, [cid(16)])).rows?.[0].j.success === true && (await q(`SELECT withdrawn_at w FROM clubs WHERE id = $1`, [cid(16)]))[0].w === null, 'F1 대전 없는 클럽은 취소')
check(/끝난 대전이 있는/.test((await tryq(`SELECT rpc_club_withdraw_cancel($1)`, [cid(13)])).error || ''), 'F2 대전 있는 클럽은 취소 거절')
check(/불참 처리된 클럽이 아닙/.test((await tryq(`SELECT rpc_club_withdraw_cancel($1)`, [cid(1)])).error || ''), 'F3 불참 아닌 클럽 취소 거절')
await withdraw(cid(1), true)
check(/불참 처리된/.test((await move(cid(1), gid(3), true)).error || ''), 'F4 불참 클럽은 조 이동 거절')
await db.query(`SELECT rpc_club_withdraw_cancel($1)`, [cid(1)])
r = await move(cid(1), gid(1), true); g = await groupOk(gid(1)); check(r.applied && g.ok && g.n === 3, 'F5 취소 후 원래 조에 다시 넣기', g)

// ── G. 권한 ──
await as(null, 'anon'); check(/메인 관리자/.test((await withdraw(cid(2), true)).error || ''), 'G1 비로그인 거절')
await as(OPER, 'authenticated'); check(/메인 관리자/.test((await withdraw(cid(2), true)).error || '') && /메인 관리자/.test((await move(cid(2), gid(3), true)).error || '') && /메인 관리자/.test((await tryq(`SELECT rpc_club_withdraw_cancel($1)`, [cid(2)])).error || ''), 'G2 보조운영자 거절')
await as(ADMIN, 'authenticated'); check((await withdraw(cid(2))).success === true, 'G3 메인 관리자 가능')
await as(null, 'service_role')
const priv = async (role, sig) => (await q(`SELECT has_function_privilege($1, $2, 'EXECUTE') ok`, [role, sig]))[0].ok
const pub = ['rpc_club_withdraw(uuid, boolean, uuid)', 'rpc_club_move_group(uuid, uuid, boolean)', 'rpc_club_withdraw_cancel(uuid)']
const inner = ['_tie_brief(uuid, uuid)', '_club_tie_started(uuid)', '_club_make_rubbers(uuid)', '_club_move_group(uuid, uuid, boolean, uuid)']
for (const s of pub) check(!(await priv('anon', s)) && await priv('authenticated', s) && await priv('service_role', s), `G4 ${s.split('(')[0]}: 비로그인 X · 로그인 O`)
for (const s of inner) check(!(await priv('anon', s)) && !(await priv('authenticated', s)) && await priv('service_role', s), `G5 ${s.split('(')[0]}: 내부용`)

// ── H. 되돌리기 ──
await db.exec(readFileSync(`${dir}/049-rollback.sql`, 'utf8'))
check((await q(`SELECT count(*)::int n FROM pg_proc WHERE proname IN ('rpc_club_withdraw', 'rpc_club_move_group', 'rpc_club_withdraw_cancel', '_club_move_group', '_tie_brief', '_club_tie_started', '_club_make_rubbers')`))[0].n === 0, 'H1 되돌리면 함수 7개 모두 없어짐')
check((await q(`SELECT count(*)::int n FROM information_schema.columns WHERE table_name = 'clubs' AND column_name = 'withdrawn_at'`))[0].n === 1, 'H2 불참 표시 칸은 남음')

console.log(`\n${pass} pass / ${fail} fail`)
process.exit(fail ? 1 : 0)
