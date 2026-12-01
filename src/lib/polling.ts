/**
 * 주기적 새로고침이 쓰는 전송량을 줄이기 위한 도우미.
 *
 * 화면이 보이지 않을 때(다른 탭, 화면 꺼짐)는 새로고침을 건너뛴다.
 * 다시 볼 때의 즉시 갱신은 각 화면의 useRefreshOnWake 가 맡고,
 * 그 훅이 없는 화면도 다음 주기에는 갱신된다.
 */
export function ifVisible<A extends unknown[]>(fn: (...args: A) => unknown) {
  return (...args: A) => {
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return
    fn(...args)
  }
}
