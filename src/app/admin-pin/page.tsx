'use client'
import { useState, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import Icon from '@/components/Icon'
import { supabase } from '@/lib/supabase'
import { useEventSelect, EventChooser, EventBar } from '@/components/useEventSelect'

export default function AdminPinPage() {
  const router = useRouter()
  // ✅ 대회 자동 선택 (같은 날 2개+면 선택 화면, ?event= 링크 지원) — 공용 훅
  const { selectedEvent, setSelectedEvent, needChoose, showChooser, chooserEvents, openChooser, cancelChooser, currentEvent, canChange } = useEventSelect()
  const [pin, setPin] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  // (대회 자동 선택·다른 탭 동기화는 useEventSelect 훅이 담당)

  async function handleSubmit() {
    if (!selectedEvent) { setError('대회 정보를 불러오는 중입니다. 잠시 후 다시 시도해주세요.'); return }
    if (!pin) { setError('마스터 PIN을 입력해주세요.'); return }
    setError(''); setLoading(true)

    const { data, error: err } = await supabase.rpc('rpc_admin_pin_login', {
      p_master_pin: pin,
      p_event_id: selectedEvent,
    })
    setLoading(false)

    if (err) { setError(err.message || '마스터 PIN이 올바르지 않습니다.'); return }
    // 연속 실패 잠금 버전은 실패를 결과로 돌려준다
    if (!data?.success || !data?.token) { setError(data?.error || '마스터 PIN이 올바르지 않습니다.'); return }

    // ✅ 화면 닫아도 세션 유지 (서버 토큰 만료 시까지)
    localStorage.setItem('admin_pin_session', JSON.stringify(data))
    router.push('/admin-pin/manage')
  }

  // ✅ 같은 날 대회가 2개 이상이면 먼저 고르게 함 · [대회 변경] 누르면 직접 고름
  if (showChooser) return <EventChooser events={chooserEvents} onPick={id => { setSelectedEvent(id); setError('') }} onCancel={cancelChooser} currentId={selectedEvent}
    {...(needChoose ? {} : { title: '대회를 선택하세요', subtitle: '참가하는 대회를 눌러주세요.' })} />

  return (
    <div className="min-h-screen bg-page text-body flex flex-col items-center px-5 pt-2 pb-8">
      <Link href="/" className="self-start inline-flex items-center gap-1 min-h-[44px] text-[15px] font-bold text-sub">
        <Icon name="chevronLeft" size={16} />홈으로
      </Link>
      <span className="mt-[18px] w-[72px] h-[72px] rounded-full bg-red-700 text-white flex items-center justify-center">
        <Icon name="shield" size={34} />
      </span>
      <h1 className="mt-3.5 text-[25px] font-extrabold tracking-tight">관리자 도구</h1>
      <p className="mt-[3px] mb-4 text-[15px] text-sub text-center">마스터 PIN을 입력하세요 (12시간 유지)</p>

      <EventBar event={currentEvent} onChange={openChooser} canChange={canChange} />
      <div className="w-full max-w-sm space-y-3">
        <input type="tel" value={pin}
          onChange={e => setPin(e.target.value.replace(/\D/g, ''))}
          onKeyDown={e => e.key === 'Enter' && handleSubmit()}
          placeholder="마스터 PIN" aria-label="마스터 PIN"
          className="tnum w-full h-[68px] text-center text-[30px] font-extrabold bg-white border-2 border-line rounded-[18px] outline-none placeholder:text-[#c3ccc6] tracking-[0.3em] placeholder:tracking-normal placeholder:text-xl focus:border-red-700" autoFocus />

        {error && <p className="text-live text-sm font-semibold text-center">{error}</p>}

        <button onClick={handleSubmit} disabled={loading || !pin}
          className="press w-full min-h-[54px] rounded-2xl text-[17px] font-extrabold tracking-tight text-white disabled:opacity-40 bg-red-700">
          {loading ? '확인 중...' : '관리자 로그인'}
        </button>
      </div>
    </div>
  )
}
