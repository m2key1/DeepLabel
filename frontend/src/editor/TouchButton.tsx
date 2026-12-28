import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { Button, Toggle } from '../components/ui/Button'

/** The grid the editors' on-screen stand-ins for keys and clicks sit in, three to a row. */
export const TOUCH_GRID = 'grid shrink-0 grid-cols-3 gap-1'

/** One of those stand-ins: an icon and its name, as a finger has no tooltip to ask. Given
 *  `on` it is a toggle. The narrow rail of a computer with a touch screen shows the name only. */
export function TouchButton({ icon, on, wide = false, children, ...props }:
  { icon: ReactNode; on?: boolean; wide?: boolean } & ButtonHTMLAttributes<HTMLButtonElement>) {
  const shared = { size: 'xs', className: `whitespace-nowrap text-[11px] ${wide ? 'col-span-3' : ''}`, ...props } as const
  const content = <><span className="hidden pointer-coarse:inline">{icon}</span>{children}</>
  return on === undefined ? <Button {...shared}>{content}</Button> : <Toggle on={on} {...shared}>{content}</Toggle>
}
