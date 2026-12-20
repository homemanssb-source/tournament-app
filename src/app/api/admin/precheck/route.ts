// ============================================================
// 대회 전 점검 API (메인 관리자 전용, 읽기만 함)
// src/app/api/admin/precheck/route.ts
//
// GET /api/admin/precheck?event_id=...
// 팀·클럽 PIN 과 앱A 신청 명단을 읽어야 해서 서버(service_role)에서 계산한다.
// 응답에는 점검 결과 문구만 나가고 PIN 값은 포함되지 않는다. DB 는 고치지 않는다.
// ============================================================
import { NextRequest, NextResponse } from 'next/server'
import { getServiceClient } from '@/lib/supabase'
import { getAppAClient } from '@/lib/app-a-server'
import { runPrecheck, summarize } from '@/lib/precheck'
import { loadPrecheckInput } from '@/lib/precheck-load'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  try {
    const auth = req.headers.get('authorization') || ''
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : ''
    if (!token) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
    const svc = getServiceClient()
    const { data, error } = await svc.auth.getUser(token)
    if (error || !data?.user) return NextResponse.json({ error: '세션이 유효하지 않습니다. 다시 로그인하세요.' }, { status: 401 })
    const { data: profile } = await svc.from('user_profiles').select('role').eq('id', data.user.id).single()
    // 점검용 보기 전용 계정(DB 역할 viewer_ro)도 볼 수 있다 — 이 API 는 읽기만 하고 응답에 PIN 이 없다
    if ((profile as any)?.role !== 'admin' && (data.user as any).role !== 'viewer_ro') return NextResponse.json({ error: '메인 관리자만 사용할 수 있습니다.' }, { status: 403 })

    const eventId = req.nextUrl.searchParams.get('event_id') || ''
    if (!/^[0-9a-f-]{36}$/i.test(eventId)) return NextResponse.json({ error: 'event_id가 필요합니다.' }, { status: 400 })

    let appA: ReturnType<typeof getAppAClient> | null = null
    try { appA = getAppAClient() } catch { appA = null }   // 앱A 키가 없는 환경이면 명단 비교만 건너뜀

    const input = await loadPrecheckInput(svc, appA, eventId)
    const items = runPrecheck(input)
    return NextResponse.json({
      event: { id: input.event.id, name: input.event.name, date: input.event.date, event_type: input.event.event_type, status: input.event.status },
      summary: summarize(items),
      items,
      // 순서표·공지 화면용: 알림을 안 켠 팀(클럽) 이름 — PIN 은 들어 있지 않다
      push_off: items.find(i => i.title.startsWith('알림을 켠'))?.list || [],
      checked_at: new Date().toISOString(),
    })
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || '점검 중 오류가 났습니다.' }, { status: 500 })
  }
}
