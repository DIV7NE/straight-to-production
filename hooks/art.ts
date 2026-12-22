// stpx's own drawings for the side panel: a pixel critter and a sparkle bar per subagent, and the context map's strips.
import type { LineRange } from '../types'

// The critter, one character per pixel: # body, o eye, a antenna tip, f foot.
const CRITTER = [
  '....a....',
  '....#....',
  '..#####..',
  '.#######.',
  '##o###o##',
  '#########',
  '.#######.',
  '..f...f..',
]
export const CRITTER_W = 36
export const CRITTER_H = 32

const PX = 4

function shade(hex: string, amount: number) {
  const n = parseInt(hex.slice(1), 16)
  const ch = (v: number) => Math.max(0, Math.min(255, Math.round(v + amount * 255)))
  const [r, g, b] = [ch(n >> 16), ch((n >> 8) & 255), ch(n & 255)]
  return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, '0')}`
}

/** The critter in `color`: it bobs and blinks while `isWorking`, and wears a check mark once done. */
export function critterSvg(color: string, isWorking: boolean, isDone: boolean): string {
  const cells: string[] = []
  CRITTER.forEach((row, y) =>
    [...row].forEach((ch, x) => {
      if (ch === '.') return
      const fill = ch === 'o' ? '#1b1b1b' : ch === 'a' ? shade(color, 0.25) : ch === 'f' ? shade(color, -0.2) : color
      const cls = ch === 'o' ? ' class="eye"' : ''
      cells.push(`<rect${cls} x="${x * PX}" y="${y * PX}" width="${PX}" height="${PX}" fill="${fill}"/>`)
    }),
  )
  const motion = isWorking
    ? '.bob{animation:stpx-bob .9s ease-in-out infinite}@keyframes stpx-bob{0%,100%{transform:translateY(0)}50%{transform:translateY(-2px)}}' +
      '.eye{animation:stpx-blink 3.2s steps(1) infinite}@keyframes stpx-blink{0%,92%{opacity:1}93%,97%{opacity:0}}'
    : ''
  const check = isDone ? `<path d="M26 4l3 3 6-6" stroke="#22c55e" stroke-width="2" fill="none" stroke-linecap="round"/>` : ''
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${CRITTER_W}" height="${CRITTER_H}" viewBox="0 0 ${CRITTER_W} ${CRITTER_H}">` +
    `<style>${motion}@media (prefers-reduced-motion: reduce){.bob,.eye{animation:none}}</style>` +
    `<g class="bob">${cells.join('')}</g>${check}</svg>`
  )
}

// A fixed speckle so the pattern stays put across redraws.
export function speckle(width: number, height: number, seed = 11) {
  const dots: string[] = []
  let s = seed
  const rand = () => (s = (s * 16807) % 2147483647) / 2147483647
  for (let x = 2; x < width - 2; x += 3) {
    if (rand() < 0.5) {
      dots.push(`<circle cx="${x + Math.round(rand() * 2)}" cy="${(1.5 + rand() * (height - 3)).toFixed(1)}" r="${(0.4 + rand() * 0.7).toFixed(2)}" opacity="${(0.3 + rand() * 0.6).toFixed(2)}"/>`)
    }
  }
  return dots.join('')
}

export const STRIP_H = 10

/** A file as a strip as long as the file is, its seen lines filled in. */
export function stripSvg(ranges: readonly LineRange[], total: number, color: string, share: number, width: number): string {
  const w = Math.max(16, Math.round(width * share))
  const at = (line: number) => (line / Math.max(1, total)) * w
  const parts = ranges.map(([a, b]) => `<rect x="${at(a - 1).toFixed(1)}" width="${Math.max(1.5, at(b) - at(a - 1)).toFixed(1)}" height="${STRIP_H}" fill="${color}"/>`)
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${STRIP_H}" viewBox="0 0 ${width} ${STRIP_H}">` +
    `<defs><clipPath id="st"><rect width="${w}" height="${STRIP_H}" rx="3"/></clipPath></defs>` +
    `<g clip-path="url(#st)"><rect width="${w}" height="${STRIP_H}" fill="#808080" opacity=".28"/>${parts.join('')}</g></svg>`
  )
}

export type Share = { tokens: number; color: string }

/** What fills the context window, side by side on a track as long as the window. */
export function sharesSvg(shares: readonly Share[], window: number, width: number): string {
  let x = 0
  const parts = shares.map(s => {
    const w = (s.tokens / Math.max(1, window)) * width
    x += w
    return `<rect x="${(x - w).toFixed(1)}" width="${Math.max(w > 0 ? 1.5 : 0, w).toFixed(1)}" height="${STRIP_H}" fill="${s.color}"/>`
  })
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${STRIP_H}" viewBox="0 0 ${width} ${STRIP_H}">` +
    `<defs><clipPath id="sh"><rect width="${width}" height="${STRIP_H}" rx="${STRIP_H / 2}"/></clipPath></defs>` +
    `<g clip-path="url(#sh)"><rect width="${width}" height="${STRIP_H}" fill="#808080" opacity=".28"/>${parts.join('')}</g></svg>`
  )
}

const CARD_BAR_H = 8

/** A card's bar: a light piece sweeps the track while the agent works, the full bar sparkles once it is done. */
export function cardBarSvg(color: string, isWorking: boolean, width: number): string {
  const w = Math.max(60, width)
  const body = isWorking
    ? `<rect width="${w}" height="${CARD_BAR_H}" rx="4" fill="${color}" opacity=".22"/>` +
      `<g clip-path="url(#cb)"><rect class="sweep" width="${Math.round(w * 0.3)}" height="${CARD_BAR_H}" fill="${color}"/></g>`
    : `<rect width="${w}" height="${CARD_BAR_H}" rx="4" fill="${color}"/><g clip-path="url(#cb)" fill="#fff">${speckle(w, CARD_BAR_H)}</g>`
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${CARD_BAR_H}" viewBox="0 0 ${w} ${CARD_BAR_H}">` +
    `<style>.sweep{animation:stpx-sweep 1.6s ease-in-out infinite}@keyframes stpx-sweep{from{transform:translateX(-${Math.round(w * 0.3)}px)}to{transform:translateX(${w}px)}}` +
    '@media (prefers-reduced-motion: reduce){.sweep{animation:none}}</style>' +
    `<defs><clipPath id="cb"><rect width="${w}" height="${CARD_BAR_H}" rx="4"/></clipPath></defs>${body}</svg>`
  )
}

export const CARD_BAR = CARD_BAR_H
