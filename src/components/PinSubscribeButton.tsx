'use client'
// src/components/PinSubscribeButton.tsx
// 기존 PIN 입력 페이지에 이 버튼만 추가하면 됩니다
// 사용법: <PinSubscribeButton pin={pin} onSuccess={() => {}} />

import { usePushSubscription } from '@/hooks/usePushSubscription'
import PushHelp, { usePushEnv } from '@/components/PushHelp'
import Icon from '@/components/Icon'

interface Props {
  pin: string          // 선수/팀장이 입력한 PIN
  mode?: 'individual' | 'team'   // 기본 undefined (자동 폴백, 구버전 호환)
  eventId?: string                // 현재 대회 스코프
  onSuccess?: () => void
}

export default function PinSubscribeButton({ pin, mode, eventId, onSuccess }: Props) {
  const { status, message, subscribeWithPin } = usePushSubscription()
  const env = usePushEnv()

  // 알림을 켤 수 없는 폰이면 버튼 대신 방법 안내 (예전엔 조용히 숨겨서 왜 없는지 몰랐음)
  if (env && env !== 'ok' && status !== 'success') return <PushHelp env={env} compact />

  async function handleClick() {
    if (!pin || pin.length < 6) return
    const ok = await subscribeWithPin(pin, { mode, eventId })
    if (ok && onSuccess) onSuccess()
  }

  if (status === 'success') {
    return (
      <div className="flex items-center gap-2 text-[14.5px] font-bold text-ink bg-soft2 px-4 py-3 rounded-2xl">
        <Icon name="bell" size={18} />
        <span>{message}</span>
      </div>
    )
  }

  return (
    <div className="space-y-1.5">
      <button
        onClick={handleClick}
        disabled={status === 'loading' || pin.length < 6}
        className="press w-full min-h-[50px] flex items-center justify-center gap-2 rounded-2xl bg-ball text-ink
          text-base font-extrabold disabled:opacity-40 disabled:cursor-not-allowed"
      >
        <Icon name="bell" size={18} />
        {status === 'loading' ? '알림 등록 중...' : '코트 배정 알림 받기'}
      </button>
      {status === 'error' && (
        <p className="text-[13.5px] text-live text-center">{message}</p>
      )}
      <p className="text-[13px] text-faint text-center">
        내 코트 차례가 되면 앱이 꺼져 있어도 알림이 와요
      </p>
    </div>
  )
}
