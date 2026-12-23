import type { ReactNode } from 'react'
import { seasonOf, type Season } from '../lib/season'

/** The same scatter on every render: a small linear congruential generator. */
function scatter(count: number, seed: number): { x: number; y: number; size: number }[] {
  let state = seed
  const next = () => (state = (state * 1103515245 + 12345) % 2147483648) / 2147483648
  return Array.from({ length: count }, () => ({ x: next() * 260, y: next() * 44, size: next() }))
}

function burst(x: number, y: number, from: number, to: number, rays: number, color: string) {
  const path = Array.from({ length: rays }, (_, i) => {
    const angle = (2 * Math.PI * i) / rays
    const at = (r: number) => `${(x + r * Math.cos(angle)).toFixed(1)} ${(y + r * Math.sin(angle)).toFixed(1)}`
    return `M${at(from)}L${at(to)}`
  }).join('')
  return <path key={`${x}-${from}`} d={path} stroke={color} strokeWidth="1.4" strokeLinecap="round" />
}

const fir = (x: number, height: number) => {
  const top = 46 - height
  const w = height * 0.32
  return <path key={x} d={`M${x} ${top}l${w} ${height * 0.55}h${-w * 0.45}l${w * 0.75} ${height * 0.45}h${-w * 2.6}l${w * 0.75} ${-height * 0.45}h${-w * 0.45}z`} fill="#3f8f6b" />
}

const egg = (x: number, color: string) => (
  <g key={x} transform={`translate(${x} 34)`}>
    <path d="M0-7c3 0 5.5 5 5.5 8.5a5.5 5.5 0 0 1-11 0C-5.5-2-3-7 0-7z" fill={color} />
    <path d="m-5 1 2-1.8 2 1.8 2-1.8 2 1.8 2-1.8" stroke="#fff" strokeWidth="1.2" fill="none" />
  </g>
)

const bat = (x: number, y: number, scale: number) => (
  <path key={x} transform={`translate(${x} ${y}) scale(${scale})`} fill="#6b4a9c"
        d="M0 0 1.5-2 2 0C5-4 9-4 12-2 9-1 8 1 8 3 6 1 4 2 3 4L0 6l-3-2C-4 2-6 1-8 3-8 1-9-1-12-2-9-4-5-4-2 0l.5-2z" />
)

const SCENES: Record<Season, ReactNode> = {
  christmas: (
    <>
      {[[112, 20], [128, 28], [146, 17], [168, 24], [6, 15]].map(([x, height]) => fir(x, height))}
      <path d="M0 42C40 34 80 46 130 41s90-6 130 1v8H0z" fill="#a9c6e4" />
      {scatter(46, 7).map(({ x, y, size }) => <circle key={x} cx={x} cy={y} r={0.6 + size} fill="#8fb4dc" />)}
    </>
  ),
  'new-year': (
    <>
      {burst(26, 15, 4, 12, 14, '#e8a020')}
      {burst(26, 15, 14, 16, 14, '#d42f3a')}
      {burst(74, 27, 4, 13, 16, '#4a7fe0')}
      {burst(74, 27, 15, 17, 16, '#c04fc0')}
      {burst(118, 13, 3, 9, 12, '#d42f3a')}
      {burst(118, 13, 11, 13, 12, '#e8a020')}
      {burst(158, 28, 4, 12, 14, '#2f9e78')}
      {burst(196, 14, 3, 9, 12, '#4a7fe0')}
      {scatter(26, 3).map(({ x, y, size }) => <circle key={x} cx={x} cy={y} r={0.4 + size * 0.6} fill="#e8a020" />)}
    </>
  ),
  easter: (
    <>
      <path d="M0 38c40-7 80 3 130-2s90-3 130 2v12H0z" fill="#7dbb6a" />
      {([[108, '#e8a13a'], [122, '#5a8fd8'], [140, '#d8699a'], [172, '#9a78d0'], [8, '#d8699a']] as const)
        .map(([x, color]) => egg(x, color))}
      {scatter(16, 11).map(({ x, size }) => (
        <circle key={x} cx={x} cy={41 + size * 5} r="1.2" fill={size > 0.5 ? '#f4d35e' : '#fff'} />
      ))}
    </>
  ),
  halloween: (
    <>
      <circle cx="112" cy="17" r="13" fill="#f0b040" />
      {bat(108, 14, 0.8)}
      {bat(144, 12, 0.6)}
      {bat(18, 9, 0.6)}
      {bat(178, 20, 0.5)}
      <path d="M0 43c50-6 90 3 140-1s80-3 120 1v7H0z" fill="#6b4a9c" />
      {[132, 164, 8].map((x) => (
        <g key={x} transform={`translate(${x} 38)`}>
          <ellipse rx="7" ry="5.5" fill="#e87a1d" />
          <path d="M0-5c0-2 .5-3 2-3.5" stroke="#4d8a3d" strokeWidth="1.5" fill="none" />
        </g>
      ))}
    </>
  ),
}

/** A scene behind the name in the top bar around a few dates, and nothing otherwise. It fades
 *  out to the right, before the page's own controls. */
export function SeasonalScene() {
  const season = seasonOf(new Date())
  if (!season) return null
  return (
    <svg aria-hidden viewBox="0 0 260 48" preserveAspectRatio="xMinYMax slice" fill="none"
         data-testid="seasonal-scene" data-season={season}
         className="pointer-events-none absolute bottom-0 left-0 h-full w-[260px] opacity-45 dark:opacity-40"
         style={{ mask: 'linear-gradient(to right, black 45%, transparent)' }}>
      {SCENES[season]}
    </svg>
  )
}

/** At Christmas the D wears a hat. */
export function SeasonalHat() {
  if (seasonOf(new Date()) !== 'christmas') return null
  return (
    <svg aria-hidden viewBox="0 0 24 24" fill="none" data-testid="seasonal-hat"
         className="pointer-events-none absolute -left-px -top-[5px] h-3.5 w-3.5 -rotate-6 transition-transform group-hover:-rotate-[18deg] motion-reduce:transition-none">
      <path d="M4 17C5 9 10 3 15 4c4 1 5 5 6 8-2-1-3-2-4-2 1 2 2 5 2 7z" fill="#d42f3a" />
      <rect x="2" y="16" width="19" height="4.5" rx="2.25" fill="#fff" stroke="#b9bec9" strokeWidth=".8" />
      <circle cx="21" cy="13" r="2.4" fill="#fff" stroke="#b9bec9" strokeWidth=".8" />
    </svg>
  )
}
