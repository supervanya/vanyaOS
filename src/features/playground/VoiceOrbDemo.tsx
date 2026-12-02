import { useEffect, useState } from "react"

import { Button } from "@/components/ui/button"
import { listenTo, loudness } from "@/features/coach/loudness"
import { VoiceOrb, type OrbMode } from "@/features/coach/VoiceOrb"
import { errorMessage } from "@/lib/errors"

const MODES: OrbMode[] = ["you", "assistant", "thinking"]

// A made-up speech rhythm: bursts of syllables with pauses between them.
function pretendLevel() {
  const seconds = performance.now() / 1000
  return Math.abs(Math.sin(seconds * 7)) * Math.max(0, Math.sin(seconds * 1.3) + 0.6) * 0.6
}

type Mic = { stream: MediaStream; context: AudioContext; meter: AnalyserNode }

export function VoiceOrbDemo() {
  const [mode, setMode] = useState<OrbMode>("you")
  const [mic, setMic] = useState<Mic | null>(null)
  const [error, setError] = useState("")

  useEffect(() => {
    if (!mic) return
    return () => {
      for (const track of mic.stream.getTracks()) track.stop()
      void mic.context.close()
    }
  }, [mic])

  async function openMic() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      const context = new AudioContext()
      setMic({ stream, context, meter: listenTo(context, stream) })
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  return (
    <div className="flex flex-col items-center gap-3 py-2">
      <VoiceOrb mode={mode} getLevel={mic ? () => loudness(mic.meter) : pretendLevel} />
      <div className="flex gap-2">
        {MODES.map((m) => (
          <Button
            key={m}
            size="sm"
            variant={m === mode ? "default" : "outline"}
            onClick={() => setMode(m)}
          >
            {m}
          </Button>
        ))}
      </div>
      <Button size="sm" variant="outline" onClick={() => (mic ? setMic(null) : void openMic())}>
        {mic ? "Back to pretend voice" : "Use my microphone"}
      </Button>
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  )
}
