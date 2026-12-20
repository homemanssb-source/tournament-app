// ============================================================
// 순서표·공지 만들기 (계산만 — DB 는 읽지도 고치지도 않는다)
// src/lib/order-sheet.ts
//
// 참가자용 표는 "시간표"가 아니라 "순서표": 코트마다 몇 번째 경기인지만 적는다.
// 시각은 시작·도착 시간만 공지 문구에 넣는다.
// ============================================================

export interface SheetItem {
  id: string
  court: string            // '회천-1'
  order: number            // 그 코트에서 남은 경기 중 몇 번째 (1부터)
  division: string
  stageLabel: string       // '1조' · '8강' · '풀리그' …
  a: string; b: string     // 이름 (미정이면 자리 이름)
  aId: string | null; bId: string | null
  date: string | null      // 부서 경기일
  playing: boolean         // 지금 경기 중
}
export interface SheetRaw {
  id: string; court: string | null; court_order: number | null; fallbackOrder: number
  status: 'PENDING' | 'IN_PROGRESS' | 'FINISHED'
  division: string; stageLabel: string
  a: string | null; b: string | null; aId: string | null; bId: string | null
  date: string | null
}

const ROUND_LABEL: Record<string, string> = {
  R128: '128강', R64: '64강', R32: '32강', R16: '16강', QF: '8강', SF: '4강', F: '결승',
  round_of_32: '32강', round_of_16: '16강', quarter: '8강', semi: '4강', final: '결승',
  full_league: '풀리그', group: '예선',
}
export function roundLabel(round: string | null | undefined, groupLabel?: string | null): string {
  if (groupLabel) return groupLabel
  return ROUND_LABEL[round || ''] || round || ''
}

// 단체전 코트 번호(전체 순번) → '회천-1' (코트판과 같은 규칙)
export function courtNumToName(venues: { short_name?: string | null; name: string; court_count?: number | null }[], n: number): string {
  if (venues.length === 0) return `코트-${n}`
  if (venues.length === 1) return `${venues[0].short_name || venues[0].name}-${n}`
  let offset = 0
  for (const v of venues) {
    const c = v.court_count || 0
    if (n <= offset + c) return `${v.short_name || v.name}-${n - offset}`
    offset += c
  }
  const last = venues[venues.length - 1]
  return `${last.short_name || last.name}-${n}`
}

const natural = (x: string, y: string) => x.localeCompare(y, 'ko', { numeric: true })

// 끝난 경기는 빼고, 코트별로 순서를 1부터 다시 매긴다
export function buildSheet(raw: SheetRaw[], date: string | null): { courts: { court: string; items: SheetItem[] }[]; noCourt: number } {
  const open = raw.filter(r => r.status !== 'FINISHED' && (!date || !r.date || r.date === date))
  const by = new Map<string, SheetRaw[]>()
  for (const r of open) { if (!r.court) continue; if (!by.has(r.court)) by.set(r.court, []); by.get(r.court)!.push(r) }
  const courts = [...by.keys()].sort(natural).map(court => {
    const list = by.get(court)!.sort((x, y) => {
      const p = (x.status === 'IN_PROGRESS' ? 0 : 1) - (y.status === 'IN_PROGRESS' ? 0 : 1)
      if (p) return p
      return (x.court_order ?? 9000 + x.fallbackOrder) - (y.court_order ?? 9000 + y.fallbackOrder) || natural(x.id, y.id)
    })
    return {
      court,
      items: list.map((r, i): SheetItem => ({
        id: r.id, court, order: i + 1, division: r.division, stageLabel: r.stageLabel,
        a: r.a || '미정', b: r.b || '미정', aId: r.aId, bId: r.bId, date: r.date, playing: r.status === 'IN_PROGRESS',
      })),
    }
  })
  return { courts, noCourt: open.filter(r => !r.court).length }
}

const nth = (n: number) => `${n}번째`

export function sheetText(title: string, courts: { court: string; items: SheetItem[] }[]): string {
  const out: string[] = [`[${title}] 코트별 경기 순서`, '']
  for (const c of courts) {
    out.push(`■ ${c.court}`)
    for (const it of c.items) out.push(`${it.order}. ${it.division} ${it.stageLabel} | ${it.a} vs ${it.b}`)
    out.push('')
  }
  out.push('※ 시간이 아니라 순서입니다. 앞 경기가 끝나면 바로 들어가 주세요.')
  return out.join('\n')
}

// 팀(클럽)별: 어느 코트 몇 번째인지
export interface PlayerRow { name: string; division: string; where: string[] }
export function buildPlayerRows(courts: { court: string; items: SheetItem[] }[]): PlayerRow[] {
  const by = new Map<string, PlayerRow>()
  for (const c of courts) for (const it of c.items) {
    for (const [id, name] of [[it.aId, it.a], [it.bId, it.b]] as [string | null, string][]) {
      if (!id) continue
      if (!by.has(id)) by.set(id, { name, division: it.division, where: [] })
      by.get(id)!.where.push(`${c.court} ${nth(it.order)}`)
    }
  }
  return [...by.values()].sort((x, y) => natural(x.division, y.division) || natural(x.name, y.name))
}
export function playerText(title: string, rows: PlayerRow[]): string {
  return [`[${title}] 내 경기 코트·순서`, '', ...rows.map(r => `${r.division} ${r.name} → ${r.where.join(', ')}`)].join('\n')
}

export function noticeText(p: {
  name: string; dateLabel: string; location: string; start: string; arrive: string; url: string; isTeam: boolean
}): string {
  const L: string[] = [`📢 ${p.name} 안내`, '']
  if (p.dateLabel) L.push(`■ 일시: ${p.dateLabel}${p.start ? ` ${p.start} 시작` : ''}`)
  if (p.location) L.push(`■ 장소: ${p.location}`)
  if (p.arrive) L.push(`■ 도착: ${p.arrive}까지 경기장에 와 주세요`)
  L.push('', '■ 내 경기 보기·점수 입력',
    `  ${p.url}`,
    p.isTeam ? '  → 주장 PIN 을 입력하면 우리 클럽 대전과 오더 제출이 나옵니다.' : '  → 본인 PIN 을 입력하면 내 경기와 코트가 나옵니다.',
    '', '■ 꼭 알림을 켜 주세요',
    '  PIN 을 넣은 뒤 [알림 켜기]를 누르면, 내 코트 차례가 됐을 때 폰으로 알려 드립니다.',
    '  아이폰은 사파리에서 공유 → "홈 화면에 추가" 후, 홈 화면 아이콘으로 열어야 알림이 옵니다.',
    '', '■ 경기 순서',
    '  코트마다 정해진 순서대로 진행합니다 (시간표가 아닙니다). 앞 경기가 끝나면 바로 들어가 주세요.',
    '  경기가 끝나면 이긴 팀이 점수를 입력해 주세요.')
  return L.join('\n')
}
