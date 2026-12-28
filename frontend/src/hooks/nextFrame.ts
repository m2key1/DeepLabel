import { flushSync } from 'react-dom'

const waiting: (() => void)[] = []
let frame = 0

export function runWaitingWork() {
  cancelAnimationFrame(frame)
  frame = 0
  if (!waiting.length) return
  const due = waiting.splice(0)
  flushSync(() => due.forEach((work) => work()))
}

// A pencil reports its place several times for every picture the screen shows. Drawn once
// for each report, an editor never gets round to showing any; gathered here they are all
// taken into account and drawn once, inside the frame that shows them.
export function inNextFrame(work: () => void) {
  waiting.push(work)
  if (!frame) frame = requestAnimationFrame(runWaitingWork)
}
