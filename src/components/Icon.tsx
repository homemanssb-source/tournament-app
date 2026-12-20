// 2027 디자인 — 이모지 대신 쓰는 선 아이콘 (24x24, stroke 기반). 제주시테니스앱 Icon.jsx 와 같은 그림체
import type { CSSProperties, ReactNode } from 'react'

const paths: Record<string, ReactNode> = {
  bracket: <><path d="M3 5h5v5H3M3 14h5v5H3M8 7.5h4v9H8M12 12h4" /><rect x="16" y="9.5" width="5" height="5" rx="1" /></>,
  ball: <><circle cx="12" cy="12" r="9" /><path d="M5.6 5.7A9 9 0 0 1 8 12a9 9 0 0 1-2.4 6.3M18.4 5.7A9 9 0 0 0 16 12a9 9 0 0 0 2.4 6.3" /></>,
  court: <><rect x="3.5" y="4" width="17" height="16" rx="1.5" /><path d="M3.5 12h17M8 4v16M16 4v16M8 12h8" /></>,
  megaphone: <><path d="M4 10v4a1 1 0 0 0 1 1h2l8 4V5L7 9H5a1 1 0 0 0-1 1Z" /><path d="M18.5 9a4 4 0 0 1 0 6M8 15v3.5a1.5 1.5 0 0 0 3 0V16.5" /></>,
  clipboard: <><rect x="5" y="4.5" width="14" height="16.5" rx="2" /><path d="M9 4.5V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v.5a1 1 0 0 1-1 1h-4a1 1 0 0 1-1-1ZM9 11.5l2 2 4-4M9 17h6" /></>,
  search: <><circle cx="11" cy="11" r="7" /><path d="m20 20-3.8-3.8" /></>,
  chevron: <path d="m9 5 7 7-7 7" />,
  chevronLeft: <path d="m15 5-7 7 7 7" />,
  chevronDown: <path d="m5 9 7 7 7-7" />,
  arrowUpRight: <path d="M7 17 17 7M9 7h8v8" />,
  key: <><circle cx="8" cy="15" r="4.5" /><path d="m11.3 11.7 8.2-8.2M16 7l3 3M13.5 9.5l2 2" /></>,
  monitor: <><rect x="3.5" y="4.5" width="17" height="12.5" rx="2" /><path d="M8.5 20.5h7M12 17v3.5" /></>,
  lock: <><rect x="5.5" y="10.5" width="13" height="10" rx="2" /><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" /></>,
  refresh: <><path d="M20 11a8 8 0 0 0-14.3-4.3L4 8.5M4 4v4.5h4.5" /><path d="M4 13a8 8 0 0 0 14.3 4.3L20 15.5M20 20v-4.5h-4.5" /></>,
  calendar: <><rect x="3.5" y="5" width="17" height="15.5" rx="2.5" /><path d="M3.5 10h17M8 3v4M16 3v4" /></>,
  pin: <><path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11Z" /><circle cx="12" cy="10" r="2.3" /></>,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7.5V12l3 2" /></>,
  trophy: <><path d="M7 4h10v5a5 5 0 0 1-10 0V4Z" /><path d="M7 6H4v1a3 3 0 0 0 3 3M17 6h3v1a3 3 0 0 1-3 3" /><path d="M12 14v4M8.5 21h7M9.5 18h5" /></>,
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  close: <path d="M6 6l12 12M18 6 6 18" />,
  bell: <><path d="M6 10a6 6 0 0 1 12 0c0 5 2 6.5 2 6.5H4S6 15 6 10Z" /><path d="M10 20a2 2 0 0 0 4 0" /></>,
  bellOff: <><path d="M8.2 5.3A6 6 0 0 1 18 10c0 2.6.5 4.2 1 5.2M16.5 16.5H4S6 15 6 10c0-.8.1-1.5.4-2.2" /><path d="M10 20a2 2 0 0 0 4 0M4 4l16 16" /></>,
  user: <><circle cx="12" cy="8" r="3.8" /><path d="M4.5 20.5a7.5 7.5 0 0 1 15 0" /></>,
  users: <><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20a6.5 6.5 0 0 1 13 0" /><path d="M16 4.8a3.5 3.5 0 0 1 0 6.4M18 14.5a6.5 6.5 0 0 1 3.5 5.5" /></>,
  unlock: <><rect x="5.5" y="10.5" width="13" height="10" rx="2" /><path d="M8.5 10.5V7.5a3.5 3.5 0 0 1 6.8-1.2" /></>,
  swap: <><path d="M4 8h14l-3.5-3.5M20 16H6l3.5 3.5" /></>,
  bars: <path d="M5 20V10M12 20V4M19 20v-7" />,
  edit: <path d="M4 20h4L19 9l-4-4L4 16v4ZM13.5 6.5l4 4" />,
  eye: <><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" /><circle cx="12" cy="12" r="2.8" /></>,
  eyeOff: <><path d="M4 4l16 16M9.9 5.8A9.6 9.6 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a16 16 0 0 1-3 3.7M6.2 7.6A15.600 15.6 0 0 0 2.500 12S6 18.5 12 18.5c1.300 0 2.500-.3 3.500-.8" /><path d="M10 10a2.800 2.800 0 0 0 4 4" /></>,
  play: <path d="M8 5.500v13l10-6.500-10-6.500Z" fill="currentColor" />,
  pause: <path d="M9 5.500v13M15 5.500v13" />,
  chevronUp: <path d="m5 15 7-7 7 7" />,
  shield: <path d="M12 3.500 5 6v5.500c0 4.300 2.900 7.700 7 9 4.100-1.300 7-4.700 7-9V6l-7-2.500Z" />,
  globe: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" /></>,
}

export type IconName = keyof typeof paths

export default function Icon({ name, size = 22, strokeWidth = 1.8, className = '', style }: {
  name: string; size?: number; strokeWidth?: number; className?: string; style?: CSSProperties
}) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round"
      className={`flex-shrink-0 ${className}`} style={style} aria-hidden="true">
      {paths[name]}
    </svg>
  )
}
