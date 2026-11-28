// Draws the meters (bars) beside list rows and slices them into image tiles
// for the glasses. All text stays in firmware text containers, so the
// images contain no text.
//
// The panel is 16 shades of green and the SDK converts PNGs to that 4-bit
// greyscale itself. Image containers are at most 288x144; the bars only
// span the meter columns, so one or two tiles cover them.

import { BODY_Y, LIST_ROW_H, LIST_X, MARGIN, SCREEN, cellRegion, rowView, type Bar, type Screen, type Tone } from './render.ts'

export const TILE_MAX = { w: 288, h: 144 }
export const MAX_TILES = 4

// Everything is drawn in *display brightness* (0 = off, 255 = full green),
// then mapped through the inverse of the panel's response curve before
// upload. Without that, a dark track comes out far too bright.
//
// Measured in evenhub-simulator 0.9.5 (grey in -> brightness out). Firmware
// text for comparison: textColor 0..4 shows at about 179, 197, 197, 230, 255.
const RESPONSE: [number, number][] = [
  [0, 0], [17, 96], [34, 131], [51, 157], [68, 179], [85, 197], [102, 214], [119, 230], [136, 244], [153, 255],
]

// LUT: wanted brightness -> grey to send.
export const PANEL_LUT = (() => {
  const lut = new Uint8Array(256)
  for (let want = 0; want < 256; want++) {
    let i = 1
    while (i < RESPONSE.length - 1 && RESPONSE[i][1] < want) i++
    const [g0, b0] = RESPONSE[i - 1]
    const [g1, b1] = RESPONSE[i]
    lut[want] = Math.round(g0 + ((Math.min(want, b1) - b0) / (b1 - b0)) * (g1 - g0))
  }
  return lut
})()

const grey = (b: number) => `rgb(${b},${b},${b})`
const TRACK = grey(70)
const FILL = grey(215)
const HOT_FILL = grey(255)

export interface Tile {
  x: number // relative to the bars region
  y: number
  w: number
  h: number
  png: Uint8Array
  key: string // changes when the pixels change
}

export interface BarsImage {
  x: number // absolute screen position of the region
  y: number
  canvas: HTMLCanvasElement // display brightness, for the phone preview
  tiles: Tile[]
}

function meter(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, f: number) {
  const r = h / 2
  ctx.fillStyle = TRACK
  ctx.beginPath()
  ctx.roundRect(x, y, w, h, r)
  ctx.fill()
  const fill = Math.max(0, Math.min(1, f))
  if (fill <= 0) return
  ctx.fillStyle = fill >= 0.9 ? HOT_FILL : FILL
  ctx.beginPath()
  ctx.roundRect(x, y, Math.max(h, w * fill), h, r)
  ctx.fill()
}

// Splits a region into at most 4 tiles that each fit the image size limits.
export function tileGrid(w: number, h: number): { x: number; y: number; w: number; h: number }[] {
  const cols = Math.ceil(w / TILE_MAX.w)
  const rows = Math.ceil(h / TILE_MAX.h)
  if (cols * rows > MAX_TILES) throw new Error(`region ${w}x${h} needs ${cols * rows} tiles`)
  const tw = Math.ceil(w / cols)
  const th = Math.ceil(h / rows)
  const out = []
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      out.push({ x: c * tw, y: r * th, w: Math.min(tw, w - c * tw), h: Math.min(th, h - r * th) })
    }
  }
  return out
}

function dataUrlBytes(url: string): Uint8Array {
  const bin = atob(url.slice(url.indexOf(',') + 1))
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

function toPanel(ctx: CanvasRenderingContext2D, w: number, h: number) {
  const img = ctx.getImageData(0, 0, w, h)
  const d = img.data
  for (let i = 0; i < d.length; i += 4) {
    const v = PANEL_LUT[d[i + 1]]
    d[i] = d[i + 1] = d[i + 2] = v
  }
  ctx.putImageData(img, 0, 0)
}

const BAR_H = 10

// Bars for a list page, or undefined when no row has one.
export function renderBars(sc: Screen): BarsImage | undefined {
  if (!sc.list) return undefined
  const region = cellRegion(sc)
  const rows = sc.list.rows.map(r => rowView(r.cell, region.w).bars)
  const all = rows.flat()
  if (!all.length) return undefined
  const left = Math.min(...all.map(b => b.x))
  const right = Math.max(...all.map(b => b.x + b.w))
  const width = Math.max(20, right - left)
  const height = Math.max(20, rows.length * LIST_ROW_H)

  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#000'
  ctx.fillRect(0, 0, width, height)
  rows.forEach((bars: Bar[], i) => {
    for (const b of bars) meter(ctx, b.x - left, i * LIST_ROW_H + LIST_ROW_H / 2 - BAR_H / 2 + 1, b.w, BAR_H, b.f)
  })
  const preview = document.createElement('canvas')
  preview.width = width
  preview.height = height
  preview.getContext('2d')!.drawImage(canvas, 0, 0)
  toPanel(ctx, width, height)

  const tiles = tileGrid(width, height).map(t => {
    const part = document.createElement('canvas')
    part.width = t.w
    part.height = t.h
    part.getContext('2d')!.drawImage(canvas, t.x, t.y, t.w, t.h, 0, 0, t.w, t.h)
    const url = part.toDataURL('image/png')
    return { ...t, png: dataUrlBytes(url), key: url }
  })
  return { x: region.x + left, y: region.y, canvas: preview, tiles }
}

// ---------- phone preview ----------

const INK: Record<Tone, string> = { bright: '#4ade80', normal: '#3fc56f', dim: '#2a8a4c' }
const PREVIEW_FONT = '18px -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif'

// An approximation of the glasses screen for the phone page. Text uses the
// phone's font at the same positions; the simulator shows the real thing.
// There's no list highlight: the firmware keeps it and doesn't report it.
export function renderPreview(sc: Screen, bars: BarsImage | undefined): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = SCREEN.width
  canvas.height = SCREEN.height
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#000'
  ctx.fillRect(0, 0, SCREEN.width, SCREEN.height)
  ctx.textBaseline = 'middle'
  ctx.font = PREVIEW_FONT
  const put = (s: string, x: number, y: number, tone: Tone, align: CanvasTextAlign = 'left') => {
    ctx.fillStyle = INK[tone]
    ctx.textAlign = align
    ctx.fillText(s, x, y)
  }
  put(sc.headerLeft, MARGIN + 6, 20, 'bright')
  put(sc.headerRight, SCREEN.width - MARGIN - 6, 20, 'dim', 'right')
  ctx.fillStyle = INK.dim
  ctx.fillRect(MARGIN, 39, SCREEN.width - 2 * MARGIN, 1)
  if (sc.list) {
    const region = cellRegion(sc)
    sc.list.rows.forEach((r, i) => {
      const y = BODY_Y + i * LIST_ROW_H
      put(r.label, LIST_X + 10, y + LIST_ROW_H / 2, 'normal')
      const v = rowView(r.cell, region.w)
      for (const s of v.segs) put(s.text, region.x + s.x, y + LIST_ROW_H / 2, v.tone, s.align === 'right' ? 'right' : 'left')
    })
    if (bars) {
      // The bars are drawn in brightness; tint them the panel's green.
      const tint = document.createElement('canvas')
      tint.width = bars.canvas.width
      tint.height = bars.canvas.height
      const tc = tint.getContext('2d')!
      tc.drawImage(bars.canvas, 0, 0)
      tc.globalCompositeOperation = 'multiply'
      tc.fillStyle = INK.bright
      tc.fillRect(0, 0, tint.width, tint.height)
      ctx.globalCompositeOperation = 'lighter'
      ctx.drawImage(tint, bars.x, bars.y)
      ctx.globalCompositeOperation = 'source-over'
    }
  } else {
    for (const c of sc.columns ?? []) {
      c.lines.forEach((line, i) => put(line, c.x, BODY_Y + 16 + i * 27, c.tone ?? 'normal'))
    }
  }
  return canvas
}
