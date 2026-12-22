// ============================================================
// 부서 고르기 (대회보기 화면)
// - 부서 5개 이하: 가로 칩 그대로
// - 부서 6개 이상(주니어 대회 등): 버튼 하나 → 아래에서 올라오는 전체 목록
//   목록은 이름 끝 괄호(학생선수 / 일반부 …)로 자동 묶음. 묶을 게 없으면 그냥 목록.
// ============================================================
'use client'
import { useEffect, useState } from 'react'
import Icon from '@/components/Icon'

export const DIVISION_SHEET_MIN = 6

interface Div { id: string; name: string }

const CHIP = 'shrink-0 min-h-[40px] px-4 rounded-full border-[1.5px] text-[15px] font-bold whitespace-nowrap'
const CHIP_ON = 'bg-ink border-ink text-white'
const CHIP_OFF = 'bg-white border-line text-sub'

interface DivGroup { title: string | null; items: { div: Div; label: string }[] }

// "남자 10세부(학생선수)" → 묶음 '학생선수', 표시 '남자 10세부'
export function groupDivisions(divs: Div[]): DivGroup[] {
  const parsed = divs.map(d => {
    const m = d.name.trim().match(/^(.+?)\s*\(([^()]+)\)$/)
    return { div: d, base: m ? m[1].trim() : d.name, key: m ? m[2].trim() : null }
  })
  const count: Record<string, number> = {}
  for (const p of parsed) if (p.key) count[p.key] = (count[p.key] || 0) + 1
  const realKeys = Object.keys(count).filter(k => count[k] >= 2)
  // 2개 이상 모이는 묶음이 둘은 있어야 묶는 의미가 있다
  if (realKeys.length < 2) return [{ title: null, items: divs.map(d => ({ div: d, label: d.name })) }]

  const groups: DivGroup[] = []
  const rest: DivGroup = { title: '기타', items: [] }
  for (const p of parsed) {
    if (p.key && count[p.key] >= 2) {
      let g = groups.find(x => x.title === p.key)
      if (!g) { g = { title: p.key, items: [] }; groups.push(g) }
      g.items.push({ div: p.div, label: p.base })
    } else {
      rest.items.push({ div: p.div, label: p.div.name })
    }
  }
  if (rest.items.length > 0) groups.push(rest)
  return groups
}

export default function DivisionPicker({ divisions, value, onChange }: {
  divisions: Div[]
  value: string
  onChange: (id: string) => void
}) {
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    window.addEventListener('keydown', onKey)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { window.removeEventListener('keydown', onKey); document.body.style.overflow = prev }
  }, [open])

  if (divisions.length <= 1) return null

  if (divisions.length < DIVISION_SHEET_MIN) {
    return (
      <div className="flex gap-1.5 overflow-x-auto hide-scrollbar -mx-4 px-4 mb-2.5">
        {divisions.map(d => (
          <button key={d.id} onClick={() => onChange(d.id)} aria-pressed={value === d.id}
            className={`${CHIP} ${value === d.id ? CHIP_ON : CHIP_OFF}`}>
            {d.name}
          </button>
        ))}
      </div>
    )
  }

  const current = divisions.find(d => d.id === value)
  const groups = groupDivisions(divisions)

  return (
    <>
      <button onClick={() => setOpen(true)} aria-haspopup="dialog" aria-expanded={open}
        className="press w-full min-h-[48px] mb-2.5 pl-4 pr-3 flex items-center gap-2 rounded-[14px] bg-white border-[1.5px] border-ink text-ink text-left">
        <span className="shrink-0 text-[12.5px] font-extrabold px-2 py-[2px] rounded-full bg-soft2">부서</span>
        <span className="flex-1 min-w-0 truncate text-[16px] font-extrabold tracking-tight">{current?.name || '부서 선택'}</span>
        <span className="tnum shrink-0 text-[13px] text-sub">{divisions.length}개 중</span>
        <Icon name="chevronDown" size={18} className="shrink-0" />
      </button>

      {open && (
        <div className="fixed inset-0 z-[90] flex items-end sm:items-center justify-center" role="dialog" aria-modal="true" aria-label="부서 선택">
          <div className="absolute inset-0 bg-black/40" onClick={() => setOpen(false)} />
          <div className="relative w-full sm:max-w-md bg-white rounded-t-2xl sm:rounded-2xl shadow-xl max-h-[80vh] flex flex-col">
            <div className="flex items-center justify-between pl-5 pr-3 pt-3 pb-2 border-b border-line">
              <h2 className="text-base font-extrabold text-body">부서 선택 <span className="tnum text-sub font-bold">{divisions.length}</span></h2>
              <button onClick={() => setOpen(false)} aria-label="닫기"
                className="w-11 h-11 flex items-center justify-center rounded-full text-faint">
                <Icon name="close" size={18} />
              </button>
            </div>
            <div className="overflow-y-auto px-4 pt-3 pb-6 space-y-4">
              {groups.map((g, gi) => (
                <section key={g.title || gi}>
                  {g.title && <h3 className="px-1 mb-1.5 text-[13.5px] font-extrabold text-sub">{g.title}</h3>}
                  <div className="grid grid-cols-2 gap-1.5">
                    {g.items.map(({ div, label }) => {
                      const on = div.id === value
                      return (
                        <button key={div.id} onClick={() => { onChange(div.id); setOpen(false) }} aria-pressed={on}
                          className={`min-h-[48px] px-3 py-2 rounded-[14px] border-[1.5px] text-[15px] leading-tight font-bold break-keep text-left flex items-center gap-1.5 ${
                            on ? 'bg-ink border-ink text-white' : 'bg-white border-line text-body'
                          }`}>
                          <span className="flex-1 min-w-0">{label}</span>
                          {on && <Icon name="check" size={16} className="shrink-0 text-ball" />}
                        </button>
                      )
                    })}
                  </div>
                </section>
              ))}
            </div>
          </div>
        </div>
      )}
    </>
  )
}
