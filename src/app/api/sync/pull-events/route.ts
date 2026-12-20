// ============================================================
// [앱B] 앱A 대회 목록 + 부서 가져오기 API
// src/app/api/sync/pull-events/route.ts
//
// 앱A events → 앱B events 동기화
// 앱A event_divisions → 앱B divisions 동기화
// ★ 수정: team_match_type 동기화 추가
// ============================================================

import { NextRequest, NextResponse } from 'next/server';
import { operatorOrCron } from '@/lib/api-auth';
import { createClient } from '@supabase/supabase-js';
import { getAppAClient } from '@/lib/app-a-server';

const corsHeaders = {
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders });
}

function getAppBServiceClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error('SUPABASE_SERVICE_ROLE_KEY not set');
  return createClient(url, key);
}

// 앱A 상태 → 여기 상태.
//   앱A 의 CLOSED 는 "신청 마감"이지 대회 종료가 아니다 → 진행(active). (예전엔 completed 로 바꿔 대회가 메인·PIN 에서 사라졌음)
function mapStatus(appAStatus: string): string {
  const s = (appAStatus || '').toUpperCase();
  if (s === 'OPEN' || s === 'ACTIVE' || s === 'CLOSED') return 'active';
  if (s === 'COMPLETED') return 'completed';
  return 'draft';
}

// ★ 신규: team_match_type → rubber_count 매핑
function getRubberCount(teamMatchType: string | null): number {
  if (teamMatchType === '5_doubles') return 5;
  return 3; // 기본값
}

export async function POST(request: NextRequest) {
  try {
    // 운영자 로그인 또는 Vercel Cron 만 (그동안 인증 없이 누구나 동기화를 실행할 수 있었음)
    if (!(await operatorOrCron(request))) {
      return NextResponse.json({ success: false, error: '로그인이 필요합니다.' }, { status: 401 });
    }
    const appA = getAppAClient();
    const appB = getAppBServiceClient();

    // 1. 앱A에서 대회 목록 조회
    const { data: appAEvents, error: fetchErr } = await appA
      .from('events')
      .select('event_id, event_name, event_date, event_type, status, description, team_member_limit, team_match_type')
      .order('event_date', { ascending: false });

    if (fetchErr) {
      return NextResponse.json(
        { success: false, error: '앱A 대회 조회 실패: ' + fetchErr.message },
        { status: 500, headers: corsHeaders },
      );
    }

    if (!appAEvents || appAEvents.length === 0) {
      return NextResponse.json(
        { success: true, message: '앱A에 대회가 없습니다.', synced: 0, skipped: 0 },
        { headers: corsHeaders },
      );
    }

    // 2. 앱B에서 이미 연결된 대회 조회
    const { data: existingEvents } = await appB
      .from('events')
      .select('id, app_a_event_id, name, date');

    const existingMap = new Map(
      (existingEvents || [])
        .filter(e => e.app_a_event_id)
        .map(e => [e.app_a_event_id, e])
    );

    let syncedCount = 0;
    let skippedCount = 0;
    let updatedCount = 0;
    let divisionsSynced = 0;
    const errors: string[] = [];

    for (const ae of appAEvents) {
      try {
        const existing = existingMap.get(ae.event_id);
        let appBEventId: string;

        if (existing) {
          appBEventId = existing.id;
          // ★ 수정: team_match_type, team_rubber_count 업데이트 추가
          // 이미 있는 대회의 상태는 운영자가 대시보드에서 정한 값을 지킨다.
          // 앱A 가 분명히 "종료(COMPLETED)"라고 할 때만 종료로 맞춘다.
          const patch: Record<string, any> = {
            name: ae.event_name,
            date: ae.event_date,
            event_type: ae.event_type || 'individual',
            team_match_type: ae.team_match_type || null,
            team_rubber_count: getRubberCount(ae.team_match_type),
          };
          if ((ae.status || '').toUpperCase() === 'COMPLETED') patch.status = 'completed';
          const { error: updateErr } = await appB
            .from('events')
            .update(patch)
            .eq('id', existing.id);

          // 대회 날짜가 옮겨졌으면, 옛 대회 날짜와 같던 부서 경기일만 같이 옮긴다 (따로 정한 날짜는 그대로)
          const oldDate = (existing as any).date as string | null;
          if (!updateErr && oldDate && ae.event_date && oldDate !== ae.event_date) {
            const { error: mdErr } = await appB.from('divisions')
              .update({ match_date: ae.event_date }).eq('event_id', existing.id).eq('match_date', oldDate);
            if (mdErr) errors.push(`${ae.event_name}: 부서 경기일 이동 실패 - ${mdErr.message}`);
          }

          if (updateErr) {
            errors.push(`${ae.event_name}: 업데이트 실패 - ${updateErr.message}`);
            continue;
          }
          updatedCount++;
        } else {
          // ★ 수정: team_match_type, team_rubber_count 삽입 추가
          const { data: newEvent, error: insertErr } = await appB
            .from('events')
            .insert({
              name: ae.event_name,
              date: ae.event_date,
              event_type: ae.event_type || 'individual',
              status: mapStatus(ae.status),
              location: '',
              app_a_event_id: ae.event_id,
              app_a_connected: true,
              team_match_type: ae.team_match_type || null,
              team_rubber_count: getRubberCount(ae.team_match_type),
            })
            .select('id')
            .single();

          if (insertErr || !newEvent) {
            errors.push(`${ae.event_name}: 추가 실패 - ${insertErr?.message}`);
            continue;
          }
          appBEventId = newEvent.id;
          syncedCount++;
        }

        // 3. 해당 대회의 부서(divisions) 동기화
        const { data: appADivs } = await appA
          .from('event_divisions')
          .select('division_id, division_name, team_match_type')
          .eq('event_id', ae.event_id)
          .order('created_at');

        if (appADivs && appADivs.length > 0) {
          // 앱B에 이미 있는 부서 조회
          const { data: existingDivs } = await appB
            .from('divisions')
            .select('id, name, team_match_type')
            .eq('event_id', appBEventId);

          const existingDivByName = new Map(
            (existingDivs || []).map(d => [d.name, d])
          );

          for (let i = 0; i < appADivs.length; i++) {
            const div = appADivs[i];
            const existingDiv = existingDivByName.get(div.division_name);
            if (existingDiv) {
              // 부서별 경기방식(3/5복식) 반영 — 이미 대전이 있는 부서는 바꾸지 않음
              if ((existingDiv.team_match_type ?? null) !== (div.team_match_type ?? null)) {
                const { count } = await appB.from('ties').select('id', { count: 'exact', head: true }).eq('division_id', existingDiv.id);
                if ((count ?? 0) > 0) {
                  errors.push(`${ae.event_name} 부서 ${div.division_name}: 앱A 경기방식이 바뀌었지만 이미 대전이 있어 반영하지 않았습니다.`);
                } else {
                  await appB.from('divisions').update({ team_match_type: div.team_match_type ?? null }).eq('id', existingDiv.id);
                }
              }
              continue;
            }

            const { error: divErr } = await appB
              .from('divisions')
              .insert({
                event_id: appBEventId,
                name: div.division_name,
                sort_order: i + 1,
                team_match_type: div.team_match_type ?? null,
              });

            if (divErr) {
              errors.push(`${ae.event_name} 부서 ${div.division_name}: ${divErr.message}`);
            } else {
              divisionsSynced++;
            }
          }
        }

      } catch (e: any) {
        errors.push(`${ae.event_name}: ${e.message}`);
      }
    }

    // 4. 앱A에서 삭제된 대회 — 앱B에는 남아 있으므로 운영자에게 알림만 (자동 삭제하지 않음)
    const appAIds = new Set(appAEvents.map(ae => ae.event_id));
    const orphans = (existingEvents || [])
      .filter(e => e.app_a_event_id && !appAIds.has(e.app_a_event_id))
      .map(e => ({ id: e.id, name: e.name }));

    return NextResponse.json({
      success: true,
      orphans,
      synced: syncedCount,
      updated: updatedCount,
      skipped: skippedCount,
      divisionsSynced,
      total: appAEvents.length,
      errors: errors.length > 0 ? errors : undefined,
    }, { headers: corsHeaders });

  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err.message },
      { status: 500, headers: corsHeaders },
    );
  }
}