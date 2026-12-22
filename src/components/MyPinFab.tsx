// ============================================================
// 화면 아래 떠 있는 '내 경기' 버튼 (대회 목록 · 대회 상세)
// - PIN 이 이 폰에 기억돼 있으면(12시간) 다시 넣지 않고 바로 내 경기 / 내 대전 목록으로
// - 없으면 PIN 입력 화면으로
// - 개인전 대회 = 선수 PIN, 단체전 대회 = 팀장 PIN, 대회 목록 = 고르는 화면
// ============================================================
'use client'
import { useRouter } from 'next/navigation'
import Icon from '@/components/Icon'

const TWELVE_H = 12 * 60 * 60 * 1000

// 이 폰에 기억된 개인전 PIN 세션 (없거나 12시간 지났으면 null)
export function readPinSession(): any | null {
  try {
    const ss = sessionStorage.getItem('pin_session')
    if (ss) return JSON.parse(ss)
    const parsed = JSON.parse(localStorage.getItem('pin_session') || 'null')
    if (parsed?._savedAt && Date.now() - parsed._savedAt < TWELVE_H) return parsed
  } catch {}
  return null
}

// 대진표에서 내 이름을 바로 찾아 주기 위한 메모 (주소에는 이름을 넣지 않는다)
const PREFILL_KEY = 'events_prefill_q'
export function setEventsPrefill(q: string) { try { sessionStorage.setItem(PREFILL_KEY, q) } catch {} }
export function readEventsPrefill(): string { try { return sessionStorage.getItem(PREFILL_KEY) || '' } catch { return '' } }

export default function MyPinFab({ kind, eventId }: {
  kind: 'individual' | 'team' | 'any'
  eventId?: string
}) {
  const router = useRouter()

  function go() {
    if (kind === 'team') {
      // 기억된 팀장 PIN 이 있으면 /pin 이 알아서 대전 목록까지 간다
      router.push(`/pin?team=1${eventId ? `&event=${eventId}` : ''}`)
      return
    }
    if (kind === 'individual') {
      const s = readPinSession()
      if (s && (!eventId || s.event_id === eventId)) { router.push('/pin/matches'); return }
      router.push(`/pin?ind=1${eventId ? `&event=${eventId}` : ''}`)
      return
    }
    router.push('/pin')
  }

  return (
    <div className="fixed inset-x-0 bottom-0 z-20 pointer-events-none flex justify-center px-4"
      style={{ paddingBottom: 'calc(14px + env(safe-area-inset-bottom))' }}>
      <button onClick={go}
        className="press pointer-events-auto min-h-[50px] pl-4 pr-5 rounded-full bg-ink text-white text-[16px] font-extrabold tracking-tight flex items-center gap-2 shadow-[0_6px_18px_rgba(0,0,0,0.28)] ring-2 ring-white/70">
        <span className="w-[30px] h-[30px] rounded-full bg-ball text-ink flex items-center justify-center">
          <Icon name={kind === 'team' ? 'clipboard' : 'ball'} size={17} />
        </span>
        {kind === 'team' ? '내 대전 · 오더' : '내 경기'}
      </button>
    </div>
  )
}
