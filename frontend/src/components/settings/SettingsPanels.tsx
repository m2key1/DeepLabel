import { useState } from 'react'
import type { ReactNode } from 'react'
import {
  HOTKEY_ACTIONS, HOTKEY_SCOPES, PAGE_OVERLAYS, SCOPE_LABEL, comboLabel, commandsFor, eventCombo, evictedBy, fixedUse, scopeOf, useSettings,
} from '../../settings'
import { useAuth } from '../../auth'
import { ApiTokens } from '../ApiTokens'
import { CharacterKeyboard } from './CharacterKeyboard'
import { ClusterSettingsPanel } from './ClusterSettingsPanel'
import { KeyboardMap } from './KeyboardMap'
import { LlmConnections } from '../llm/LlmConnections'
import { CheckField } from '../ui/Field'
import { Section, SubHeading } from '../ui/Section'
import { Segmented } from '../ui/Segmented'

export interface SettingsPanel {
  id: string
  label: string
  node: ReactNode
}

/** Your own settings, one panel each, shown as tabs on your profile. */
export function useSettingsPanels(): SettingsPanel[] {
  const { can } = useAuth()
  const { hotkeys, pageOverlays, lineFill, dimNearby, shareActivity, showActivity, save } = useSettings()
  const [capturing, setCapturing] = useState<string | null>(null)
  const [refused, setRefused] = useState<string | null>(null)
  const capture = (id: string | null) => {
    setCapturing(id)
    setRefused(null)
  }
  // A combo runs one command wherever the two could both be on screen, so binding it
  // here takes it off whatever held it there - otherwise the same key would fire two
  // things and the loser would look broken. The page viewer and the map editor never
  // share a screen, so a letter may mean one thing in each.
  const rebind = (id: string, combo: string) => {
    const next = { ...hotkeys, [id]: combo }
    for (const taken of evictedBy(hotkeys, id, combo)) next[taken] = ''
    save({ hotkeys: next })
    capture(null)
  }
  const label = (id: string) => HOTKEY_ACTIONS.find((a) => a.id === id)?.label ?? id
  const sharedWith = (id: string) =>
    commandsFor(hotkeys, hotkeys[id]).filter((other) => other !== id)
  const unbind = (id: string) => save({ hotkeys: { ...hotkeys, [id]: '' } })
  const keyBtn =
    'min-w-20 rounded border border-line-strong px-2 py-1 text-center text-sm font-medium text-ink hover:border-accent'

  return [
    { id: 'together', label: 'Working together', node: (
      <Section title="Working together">
        <div className="space-y-2 text-sm">
          <CheckField
            data-testid="share-activity"
            checked={shareActivity}
            onChange={(on) => save({ share_activity: on })}
            label="Share what I am working on"
            help="Others see which dataset and page you have open. Off keeps that to yourself: you still count as online, and you still see them."
          />
          <CheckField
            data-testid="show-activity"
            checked={showActivity}
            onChange={(on) => save({ show_activity: on })}
            label="Show where others are"
            help="Who is online in the nav bar, avatars on datasets and pages, and a notice when someone
                  else has the page you open."
          />
        </div>
      </Section>
    ) },
    { id: 'visibility', label: 'Default visibility', node: (
      <Section title="Default visibility">
        <p className="mb-2 text-xs text-ink-muted">
          What a page shows when you open it. An overlay you toggle in the viewer stays that way on the
          pages you go on to, until you leave the viewer.
        </p>
        <div className="space-y-2 text-sm">
          {PAGE_OVERLAYS.map((overlay) => (
            <CheckField
              key={overlay.id}
              data-testid={`overlay-default-${overlay.id}`}
              checked={pageOverlays[overlay.id]}
              onChange={(on) => save({ page_overlays: { ...pageOverlays, [overlay.id]: on } })}
              label={overlay.label}
              help={overlay.note}
            />
          ))}
        </div>
        <div role="group" aria-labelledby="line-fill-label" className="mt-4 border-t border-line pt-3 text-sm">
          <p id="line-fill-label" className="font-medium">Fill colours of lines</p>
          <p className="mb-2 text-xs text-ink-muted">
            What Fill in the viewer does. Two colours show where one line ends and the next begins; with
            one colour, places where lines overlap stand out darker.
          </p>
          <Segmented
            value={lineFill}
            onChange={(fill) => save({ line_fill: fill })}
            options={[
              { value: 'alternating', label: 'Two colours in turn' },
              { value: 'single', label: 'One colour' },
            ]}
            className="w-fit"
          />
        </div>
        <div className="mt-4 border-t border-line pt-3 text-sm">
          <CheckField
            data-testid="dim-nearby"
            checked={dimNearby}
            onChange={(on) => save({ dim_nearby: on })}
            label="Dim nearby shapes while drawing"
            help="While you draw or reshape in an editor, the shapes close by lose their fill and label and
                  keep a faint outline."
          />
        </div>
      </Section>
    ) },
    { id: 'keys', label: 'Keyboard shortcuts', node: (
      <Section
        title="Keyboard shortcuts"
        actions={
          <button
            onClick={() => save({ hotkeys: {} })}
            className="ml-auto text-xs text-ink-muted hover:text-accent-ink"
          >
            Reset to defaults
          </button>
        }
      >
        <p className="mb-3 text-xs text-ink-muted">
          Click a shortcut, then press the key - hold Shift, Ctrl, Alt, or ⌘ to bind a combo. Esc
          cancels, and × takes a key off again. Most commands start unbound; binding a key that is
          already taken moves it, unless the two can never be on screen together. Keys with a fixed
          use, such as the digits and the arrows, cannot be bound. A command only answers on a page
          that offers it.
        </p>
        <KeyboardMap scopes={HOTKEY_SCOPES} hotkeys={hotkeys} onBind={rebind} />
        <div className="space-y-4">
          {HOTKEY_SCOPES.map((scope) => (
            <div key={scope} data-testid="hotkey-group" data-group={SCOPE_LABEL[scope]}>
              <SubHeading>{SCOPE_LABEL[scope]}</SubHeading>
              <div className="divide-y divide-line rounded-md border border-line">
                {HOTKEY_ACTIONS.filter((a) => a.scope === scope).map((a) => (
                  <div key={a.id} data-testid="hotkey-row" data-command={a.id}
                       className="flex items-center justify-between gap-2 px-3 py-2">
                    <span className="min-w-0 text-sm text-ink">
                      {a.label}
                      {sharedWith(a.id).map((other) => (
                        <span key={other} className="ml-2 text-xs text-ink-subtle">
                          also {SCOPE_LABEL[scopeOf(other)]}: {label(other)}
                        </span>
                      ))}
                      {capturing === a.id && refused && (
                        <span role="alert" className="block text-xs text-danger">
                          That key always {refused}. Press another one.
                        </span>
                      )}
                    </span>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        data-testid="hotkey-bind"
                        data-capture-keys=""
                        onClick={() => capture(a.id)}
                        onBlur={() => { if (capturing === a.id) capture(null) }}
                        onKeyDown={(e) => {
                          if (capturing !== a.id) return
                          e.preventDefault()
                          if (e.key === 'Escape') return capture(null)
                          const combo = eventCombo(e.nativeEvent)
                          if (!combo) return
                          const use = fixedUse(combo)
                          if (use) setRefused(use)
                          else rebind(a.id, combo)
                        }}
                        className={`${keyBtn} ${capturing === a.id ? 'border-accent text-accent-ink' : ''}`}
                      >
                        {capturing === a.id ? 'press a key…' : comboLabel(hotkeys[a.id])}
                      </button>
                      <button
                        data-testid="hotkey-clear"
                        onClick={() => unbind(a.id)}
                        disabled={!hotkeys[a.id]}
                        aria-label={`Clear the shortcut for ${a.label}`}
                        className="px-1 text-sm text-ink-subtle hover:text-danger disabled:opacity-30 disabled:hover:text-ink-subtle"
                      >
                        ×
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </Section>
    ) },
    { id: 'characters', label: 'Character keyboard', node: <CharacterKeyboard /> },
    { id: 'tokens', label: 'API tokens', node: (
      <ApiTokens />
    ) },
    { id: 'llm', label: 'LLM connections', node: (
      <LlmConnections />
    ) },
    ...(can('train.cluster') ? [{ id: 'cluster', label: 'Cluster (SLURM)', node: (
      <ClusterSettingsPanel />
    ) }] : []),
  ]
}
