import type { ReactNode } from 'react'

/** The frame both annotation editors share: one header strip, a left rail of panels,
 *  the canvas, and a status footer. The pages own everything inside the slots - the
 *  page viewer keeps its OCR panel and loupe in the canvas slot, the tile editor its
 *  brush and export panels in the rail - so the frame decides only where things go. */
export function EditorShell({ header, headerTestId, rail, wideRail = false, canvas, status, style }: {
  header: { left: ReactNode; actions?: ReactNode }
  headerTestId?: string
  /** null when the editor has no rail to show, as the viewer outside edit mode. */
  rail: ReactNode | null
  /** Room for a pen row that carries more than its name, as layout pens with shapes do. */
  wideRail?: boolean
  canvas: ReactNode
  status: ReactNode
  style?: React.CSSProperties
}) {
  return (
    // h-full, not h-screen: the app shell already reserves the nav bar's height.
    <div className="flex h-full flex-col overflow-hidden" style={style}>
      {/* One row, and below lg (xl under a finger, whose buttons are wider) two, the actions under the name: only the window's width
          decides, for the canvas would move under the pointer if a name or a hint changing
          length could grow the header. What does not fit a row scrolls along it instead. A
          phone's few actions stay beside the name. */}
      <header
        data-testid={headerTestId}
        className="flex shrink-0 items-center gap-x-3 gap-y-2 border-b border-line px-4 py-2 max-lg:flex-wrap pointer-coarse:max-xl:flex-wrap phone:flex-nowrap phone:px-3 phone:py-1"
      >
        <div className="flex min-w-0 flex-1 items-center gap-3 overflow-x-auto whitespace-nowrap no-scrollbar max-lg:basis-full pointer-coarse:max-xl:basis-full phone:basis-0 phone:gap-1.5">
          {header.left}
        </div>
        {header.actions && (
          <div className="flex min-w-0 items-center gap-2 overflow-x-auto no-scrollbar max-lg:basis-full pointer-coarse:max-xl:basis-full phone:shrink-0 phone:basis-auto">
            {header.actions}
          </div>
        )}
      </header>
      <div className="flex min-h-0 flex-1">
        {rail && (
          // min-h-0 as well as overflow: a flex child's minimum height is its content by
          // default, so without it the rail grows to fit and every overflow inside it is
          // moot - which is how a long list once painted over the panels below it. Wider
          // where a finger's larger buttons would leave a row's name no room, from a tablet up.
          <aside className={`flex min-h-0 ${wideRail ? 'w-64 pointer-coarse:md:w-76' : 'w-56 pointer-coarse:md:w-72'} shrink-0 flex-col gap-3 overflow-y-auto border-r border-line p-3`}>
            {rail}
          </aside>
        )}
        <main className="relative flex min-h-0 min-w-0 flex-1 flex-col">{canvas}</main>
      </div>
      {status}
    </div>
  )
}
