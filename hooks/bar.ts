// stpx's progress row: a Claude-orange gradient track, a speckle of light over the filled part, and a count tag at the fill's edge.
export const BAR_COLORS = { LIGHT: '#f4b896', MID: '#d97757', DEEP: '#b3532e' }
export const BAR_H = 22

const TRACK = 14
const FONT = 'system-ui, Segoe UI, sans-serif'
const CHAR = 0.56

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
const widthOf = (s: string, size: number) => s.length * size * CHAR

function shorten(s: string, size: number, maxPx: number) {
  const fits = Math.floor(maxPx / (size * CHAR))
  return s.length <= fits ? s : `${s.slice(0, Math.max(1, fits - 1))}…`
}

// A fixed pseudo-random speckle, so the pattern stays put as the bar redraws.
function speckle(width: number, height: number) {
  const dots: string[] = []
  let seed = 7
  const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  for (let x = 3; x < width - 2; x += 3) {
    if (next() < 0.55) {
      const r = (0.4 + next() * 0.8).toFixed(2)
      const op = (0.25 + next() * 0.6).toFixed(2)
      dots.push(`<circle cx="${x + Math.round(next() * 2)}" cy="${(2 + next() * (height - 4)).toFixed(1)}" r="${r}" opacity="${op}"/>`)
    }
  }
  return dots.join('')
}

export type BarRow = { title: string; label: string; done: number; total: number; isLive: boolean }

/** The whole row as one SVG, `width` pixels wide: dot and title, track, tag, percent. */
export function barSvg(row: BarRow, width: number): string {
  const share = row.total > 0 ? row.done / row.total : 0
  const title = shorten(row.title, 13, width * 0.3)
  const trackX = Math.round(16 + widthOf(title, 13) + 14)
  const trackW = Math.max(80, width - trackX - 48)
  const filled = Math.round(trackW * share)
  const nextEdge = row.isLive && row.total > 0 ? Math.round((trackW * Math.min(row.total, row.done + 1)) / row.total) : filled
  const tag = `${row.label} ${row.done}/${row.total}`
  const tagW = Math.round(widthOf(tag, 11) + 18)
  const tagX = Math.min(trackW - tagW, Math.max(0, filled - tagW))
  const top = (BAR_H - TRACK) / 2
  const isDone = row.total > 0 && row.done === row.total

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${BAR_H}" viewBox="0 0 ${width} ${BAR_H}">`,
    '<style>',
    '.ttl{fill:#202020}.pct{fill:#707070}.bed{fill:#f6e4da}',
    '@media (prefers-color-scheme: dark){.ttl{fill:#eeeeee}.pct{fill:#9e9e9e}.bed{fill:#3a2820}}',
    '.pulse{animation:stpx-pulse 1.8s ease-in-out infinite}@keyframes stpx-pulse{0%,100%{opacity:.15}50%{opacity:.45}}',
    `.glint{animation:stpx-glint 3s linear infinite}@keyframes stpx-glint{from{transform:translateX(-60px)}to{transform:translateX(${filled + 60}px)}}`,
    '@media (prefers-reduced-motion: reduce){.pulse,.glint{animation:none}}',
    '</style>',
    '<defs>',
    `<linearGradient id="stpx-fill"><stop offset="0" stop-color="${BAR_COLORS.LIGHT}"/><stop offset=".6" stop-color="${BAR_COLORS.MID}"/><stop offset="1" stop-color="${BAR_COLORS.DEEP}"/></linearGradient>`,
    '<linearGradient id="stpx-glint"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".45"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>',
    `<clipPath id="stpx-track"><rect width="${trackW}" height="${TRACK}" rx="${TRACK / 2}"/></clipPath>`,
    `<clipPath id="stpx-done"><rect width="${filled}" height="${TRACK}"/></clipPath>`,
    '</defs>',
    `<circle cx="6" cy="${BAR_H / 2}" r="4" fill="${BAR_COLORS.MID}"/>`,
    `<text class="ttl" x="16" y="${BAR_H / 2 + 4.5}" font-family="${FONT}" font-size="13" font-weight="600">${esc(title)}</text>`,
    `<g transform="translate(${trackX} ${top})">`,
    `<rect class="bed" width="${trackW}" height="${TRACK}" rx="${TRACK / 2}"/>`,
    '<g clip-path="url(#stpx-track)">',
    nextEdge > filled ? `<rect class="pulse" x="${filled}" width="${nextEdge - filled}" height="${TRACK}" fill="${BAR_COLORS.MID}"/>` : '',
    filled > 0 ? `<rect width="${filled}" height="${TRACK}" fill="url(#stpx-fill)"/>` : '',
    filled > 0 ? `<g clip-path="url(#stpx-done)" fill="#fff">${speckle(filled, TRACK)}</g>` : '',
    filled > 0 && !isDone ? `<g clip-path="url(#stpx-done)"><rect class="glint" width="60" height="${TRACK}" fill="url(#stpx-glint)"/></g>` : '',
    '</g>',
    `<rect x="${tagX}" width="${tagW}" height="${TRACK}" rx="${TRACK / 2}" fill="${BAR_COLORS.DEEP}"/>`,
    `<text x="${tagX + tagW / 2}" y="${TRACK / 2 + 4}" text-anchor="middle" font-family="${FONT}" font-size="11" font-weight="600" fill="#fff">${esc(tag)}</text>`,
    '</g>',
    `<text class="pct" x="${width - 4}" y="${BAR_H / 2 + 4.5}" text-anchor="end" font-family="${FONT}" font-size="12.5">${Math.round(share * 100)}%</text>`,
    '</svg>',
  ].join('')
}

/** The terminal's row: how many cells are filled, pulsing for the step in progress, and empty. */
export function barCells(done: number, total: number, isLive: boolean, cells: number) {
  const fill = total > 0 ? Math.round((cells * done) / total) : 0
  const live = isLive && total > 0 ? Math.max(0, Math.round((cells * Math.min(total, done + 1)) / total) - fill) : 0
  return { fill, live, empty: Math.max(0, cells - fill - live) }
}
