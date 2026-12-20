'use client'
// 글씨 크게 보기 — 첫 화면의 가+ 버튼으로 켜고, 이 기기에 기억한다.
// 이 훅을 쓰는 화면(첫 화면·대회 목록·대회 상세)에서만 적용되고, 화면을 나가면 풀린다.
// (운영 화면은 표·코트판 배치가 촘촘해서 확대하면 깨질 수 있어 제외)
import { useCallback, useEffect, useState } from 'react'

const KEY = 'jta-big-text'

export function useBigText(): [boolean, () => void] {
  const [on, setOn] = useState(false)

  useEffect(() => {
    let saved = false
    try { saved = localStorage.getItem(KEY) === '1' } catch {}
    setOn(saved)
    document.documentElement.classList.toggle('big-text', saved)
    return () => document.documentElement.classList.remove('big-text')
  }, [])

  const toggle = useCallback(() => {
    const next = !document.documentElement.classList.contains('big-text')
    document.documentElement.classList.toggle('big-text', next)
    try { localStorage.setItem(KEY, next ? '1' : '0') } catch {}
    setOn(next)
  }, [])

  return [on, toggle]
}
