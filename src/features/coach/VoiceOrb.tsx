// Shows who is talking in a voice session: a blue ring of bars that follows the
// microphone for the owner, a glowing amber shape that follows the reply for
// the assistant, and circling dots while it thinks.

import { useEffect, useEffectEvent, useRef } from "react"
import { cn } from "@/lib/utils"

export type OrbMode = "you" | "assistant" | "thinking"

const LOOK: Record<OrbMode, { label: string; tone: string }> = {
  you: { label: "You", tone: "text-info" },
  assistant: { label: "Assistant", tone: "text-warning" },
  thinking: { label: "Thinking…", tone: "text-muted-foreground" },
}
const SIZE = 160
const MID = SIZE / 2
const CORE = SIZE * 0.2
const TURN = Math.PI * 2
const BARS = 48
const BLOB_POINTS = 72
const BLOB_ALPHA = [1, 0.35, 0.15]

// A ring of bars that grow outward with the microphone.
function paintYou(ctx: CanvasRenderingContext2D, level: number, seconds: number) {
  ctx.lineWidth = 3
  ctx.lineCap = "round"
  ctx.globalAlpha = 0.15
  ctx.beginPath()
  ctx.arc(MID, MID, CORE - 4, 0, TURN)
  ctx.fill()
  ctx.globalAlpha = 0.9
  ctx.beginPath()
  for (let i = 0; i < BARS; i++) {
    const angle = (i / BARS) * TURN
    const share = 0.35 + 0.65 * Math.abs(Math.sin(i * 1.7 + seconds * 5))
    const from = CORE + 4
    const to = from + 2 + level * share * (MID - from - 6)
    ctx.moveTo(MID + from * Math.cos(angle), MID + from * Math.sin(angle))
    ctx.lineTo(MID + to * Math.cos(angle), MID + to * Math.sin(angle))
  }
  ctx.stroke()
}

// A glowing filled shape whose outer layers swell with the reply.
function paintAssistant(ctx: CanvasRenderingContext2D, level: number, seconds: number) {
  for (let layer = BLOB_ALPHA.length - 1; layer >= 0; layer--) {
    const radius = CORE * (1.15 + layer * (0.1 + level * 0.4))
    const wobble = CORE * (0.05 + level * 0.25)
    ctx.beginPath()
    for (let i = 0; i < BLOB_POINTS; i++) {
      const angle = (i / BLOB_POINTS) * TURN
      const wave =
        Math.sin(3 * angle + seconds * 2.1 + layer) +
        Math.sin(5 * angle - seconds * 3.3 + layer * 2)
      const r = radius + (wobble * wave) / 2
      ctx.lineTo(MID + r * Math.cos(angle), MID + r * Math.sin(angle))
    }
    ctx.closePath()
    ctx.globalAlpha = BLOB_ALPHA[layer] ?? 0
    ctx.shadowBlur = layer === 0 ? 12 + level * 24 : 0
    ctx.fill()
  }
  ctx.shadowBlur = 0
}

// Three dots chasing each other round a circle.
function paintThinking(ctx: CanvasRenderingContext2D, seconds: number) {
  for (let dot = 0; dot < 3; dot++) {
    const angle = seconds * 3 - dot * 0.6
    ctx.globalAlpha = 0.9 - dot * 0.3
    ctx.beginPath()
    ctx.arc(MID + CORE * Math.cos(angle), MID + CORE * Math.sin(angle), 5 - dot, 0, TURN)
    ctx.fill()
  }
}

function paint(
  ctx: CanvasRenderingContext2D,
  mode: OrbMode,
  level: number,
  seconds: number,
  color: string,
) {
  ctx.clearRect(0, 0, SIZE, SIZE)
  ctx.fillStyle = ctx.strokeStyle = ctx.shadowColor = color
  if (mode === "you") paintYou(ctx, level, seconds)
  else if (mode === "assistant") paintAssistant(ctx, level, seconds)
  else paintThinking(ctx, seconds)
}

export function VoiceOrb({ mode, getLevel }: { mode: OrbMode; getLevel: () => number }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const read = useEffectEvent(() => ({ shown: mode, heard: getLevel() }))

  useEffect(() => {
    const canvas = canvasRef.current
    const ctx = canvas?.getContext("2d")
    if (!canvas || !ctx) return
    const scale = window.devicePixelRatio
    canvas.width = canvas.height = SIZE * scale
    ctx.scale(scale, scale)
    let level = 0
    let frame = requestAnimationFrame(function draw(ms) {
      const { shown, heard } = read()
      level += (heard - level) * 0.25
      // The colour comes from the text colour, so it follows the theme.
      paint(ctx, shown, level, ms / 1000, getComputedStyle(canvas).color)
      frame = requestAnimationFrame(draw)
    })
    return () => cancelAnimationFrame(frame)
  }, [])

  return (
    <div className={cn("flex flex-col items-center", LOOK[mode].tone)}>
      <canvas ref={canvasRef} aria-hidden style={{ width: SIZE, height: SIZE }} />
      <output className="text-xs font-medium">{LOOK[mode].label}</output>
    </div>
  )
}
