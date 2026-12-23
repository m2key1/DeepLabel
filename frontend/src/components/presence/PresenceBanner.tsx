import type { PresenceEntry } from '../../api'
import { distinctPeople } from './location'
import { PresenceAvatars } from './PresenceAvatars'

function listNames(names: string[]): string {
  if (names.length <= 2) return names.join(' and ')
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

// Shown in an editor's header while someone else has the same page open. Edits are
// last-write-wins, so this is the moment to coordinate, not after.
export function PresenceBanner({ entries, what = 'page' }: { entries: PresenceEntry[]; what?: 'page' | 'tile' }) {
  const people = distinctPeople(entries)
  if (people.length === 0) return null
  const editing = people.filter((p) => p.editing)
  const names = listNames(people.map((p) => p.username))
  const verb = editing.length === people.length ? (people.length === 1 ? 'is editing' : 'are editing')
    : people.length === 1 ? 'has' : 'have'
  const object = verb.endsWith('editing') ? `this ${what}` : `this ${what} open`
  const sentence = `${names} ${verb} ${object}`
  return (
    // Its names may be of any length, so in a full header the sentence gives way before the controls do (#224).
    <span
      data-testid="presence-banner"
      role="status"
      title={sentence}
      className="grid shrink-[99] grid-cols-[auto_minmax(0,max-content)] items-center"
    >
      <PresenceAvatars entries={entries} />
      {/* Cut short while enough of it is left to read; below that it wraps under the strut, out of sight. */}
      <span className="flex h-5 flex-wrap overflow-hidden">
        <span className="h-5 w-0" />
        <span
          data-testid="presence-sentence"
          className="ml-1.5 h-5 grow basis-28 truncate rounded bg-warn/10 px-2 text-[11px] font-medium leading-5 text-warn"
        >
          {sentence}
        </span>
      </span>
    </span>
  )
}
