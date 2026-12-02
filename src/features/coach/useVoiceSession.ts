// One OpenAI Realtime session over WebRTC, held by the browser. The session was
// configured when its secret was minted; this connects, loads the history,
// answers lookups, and closes everything on stop, on failure and on unmount.
// What happens to each event is decided in ./voice; this carries it out.

import { useEffect, useEffectEvent, useRef, useState } from "react"
import { listenTo, loudness } from "./loudness"
import { initialVoiceState, reduceVoiceEvent, type VoiceStatus, type VoiceTurn } from "./voice"

const CALLS_URL = "https://api.openai.com/v1/realtime/calls"
const HISTORY_TURNS = 20
const IDLE_MS = 3 * 60 * 1000

type Connection = {
  pc: RTCPeerConnection
  channel: RTCDataChannel
  sender: RTCRtpSender
  audio: HTMLAudioElement
  /** Aborted once the connection is closed, for whatever reason. */
  closed: AbortController
  /** Settles when the session can take events, or fails to. */
  ready: Promise<void>
  mic: MediaStream | null
  wakeLock: WakeLockSentinel | null
  /** Loudness of each side, once the microphone is open. */
  meters: { context: AudioContext; mic: AnalyserNode; reply: AnalyserNode | null } | null
}

const send = (c: Connection, event: object) => c.channel.send(JSON.stringify(event))

// Safe to call more than once: a mic or wake lock that arrives after the
// first call is released by the next.
function close(c: Connection) {
  c.closed.abort()
  c.pc.close()
  c.audio.srcObject = null
  for (const track of c.mic?.getTracks() ?? []) track.stop()
  void c.wakeLock?.release()
  void c.meters?.context.close()
}

const historyItem = ({ role, content }: VoiceTurn) => ({
  type: "conversation.item.create",
  item: {
    type: "message",
    role,
    content: [{ type: role === "user" ? "input_text" : "output_text", text: content }],
  },
})

export function useVoiceSession(options: {
  getSecret: () => Promise<string>
  history: VoiceTurn[]
  runTool: (name: string, argsJson: string) => Promise<string>
  describeTool: (name: string, argsJson: string) => string
  onTurn: (turn: VoiceTurn) => void
}): {
  status: VoiceStatus
  error: string | null
  activity: string | null
  partial: string
  micOn: boolean
  /** How loud whoever is talking is right now, from 0 to 1. */
  level: () => number
  startVoice: () => Promise<void>
  /** Resolves false when the text could not be handed to the session. */
  sendText: (text: string) => Promise<boolean>
  stop: () => void
} {
  const { getSecret, history, runTool, describeTool, onTurn } = options
  const [state, setState] = useState(initialVoiceState)
  // The same state, read synchronously between events.
  const latest = useRef(initialVoiceState)
  const [conn, setConn] = useState<Connection | null>(null)
  const [micOn, setMicOn] = useState(false)

  function apply(c: Connection, event: unknown) {
    const result = reduceVoiceEvent(latest.current, event, new Date().toISOString())
    latest.current = result.state
    setState(result.state)
    for (const effect of result.effects) {
      if (effect.type === "turn") onTurn(effect.turn)
      else if (effect.type === "tool") void answer(c, effect.callId, effect.name, effect.argsJson)
      else send(c, { type: "response.create", response: { output_modalities: [effect.modality] } })
    }
  }

  async function answer(c: Connection, callId: string, name: string, argsJson: string) {
    try {
      const output = await runTool(name, argsJson)
      if (c.closed.signal.aborted) return
      send(c, {
        type: "conversation.item.create",
        item: { type: "function_call_output", call_id: callId, output },
      })
      apply(c, { type: "local.toolDone", callId, modality: c.mic ? "audio" : "text" })
    } catch (err) {
      fail(c, err)
    }
  }

  function fail(c: Connection, error: unknown) {
    const stopped = c.closed.signal.aborted
    close(c)
    if (stopped) return
    setConn(null)
    setMicOn(false)
    apply(c, { type: "local.failed", error })
  }

  function stop() {
    if (!conn) return
    close(conn)
    setConn(null)
    setMicOn(false)
    apply(conn, { type: "local.stopped" })
  }

  function connect(): Connection {
    if (conn) return conn
    const pc = new RTCPeerConnection()
    const audio = document.createElement("audio")
    audio.autoplay = true
    pc.addEventListener("track", (e) => {
      audio.srcObject = e.streams[0] ?? null
    })
    // An audio line with no track yet: typed sessions never open the
    // microphone, and startVoice attaches it later without renegotiating.
    const { sender } = pc.addTransceiver("audio", { direction: "sendrecv" })
    const channel = pc.createDataChannel("oai-events")
    const closed = new AbortController()
    const establish = async () => {
      const secret = await getSecret()
      const offer = await pc.createOffer()
      await pc.setLocalDescription(offer)
      const res = await fetch(CALLS_URL, {
        method: "POST",
        body: offer.sdp ?? null,
        headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/sdp" },
        signal: closed.signal,
      })
      if (!res.ok) throw new Error(`OpenAI refused the voice connection (${res.status}).`)
      await pc.setRemoteDescription({ type: "answer", sdp: await res.text() })
      closed.signal.throwIfAborted()
      if (channel.readyState !== "open") {
        await new Promise((resolve, reject) => {
          channel.addEventListener("open", resolve, { once: true })
          closed.signal.addEventListener("abort", reject, { once: true })
        })
      }
      for (const turn of history.slice(-HISTORY_TURNS)) {
        channel.send(JSON.stringify(historyItem(turn)))
      }
    }
    const c: Connection = {
      pc,
      channel,
      sender,
      audio,
      closed,
      ready: establish().then(() => apply(c, { type: "local.connected" })),
      mic: null,
      wakeLock: null,
      meters: null,
    }
    apply(c, { type: "local.connecting" })
    setConn(c)
    return c
  }

  async function startVoice() {
    const c = connect()
    try {
      await c.ready
      if (c.mic) return
      const mic = await navigator.mediaDevices.getUserMedia({ audio: true })
      // Another call opened it first, or the session ended while we asked.
      if (c.mic || c.closed.signal.aborted) {
        for (const track of mic.getTracks()) track.stop()
        return
      }
      c.mic = mic
      const context = new AudioContext()
      const reply = c.audio.srcObject
      c.meters = {
        context,
        mic: listenTo(context, mic),
        reply: reply instanceof MediaStream ? listenTo(context, reply) : null,
      }
      c.wakeLock = (await navigator.wakeLock?.request("screen").catch(() => null)) ?? null
      await c.sender.replaceTrack(mic.getAudioTracks()[0] ?? null)
      c.closed.signal.throwIfAborted()
      setMicOn(true)
    } catch (err) {
      fail(c, err)
    }
  }

  async function sendText(text: string) {
    const c = connect()
    try {
      await c.ready
      send(c, {
        type: "conversation.item.create",
        item: { type: "message", role: "user", content: [{ type: "input_text", text }] },
      })
      apply(c, { type: "local.typed", text })
      return true
    } catch (err) {
      fail(c, err)
      return false
    }
  }

  const onMessage = useEffectEvent((c: Connection, data: unknown) => {
    if (typeof data !== "string") return
    let event: unknown
    try {
      event = JSON.parse(data)
    } catch {
      return
    }
    apply(c, event)
  })
  const onLost = useEffectEvent((c: Connection) =>
    fail(c, new Error("The voice connection was lost.")),
  )
  const onIdle = useEffectEvent(stop)

  // Listens to the open connection, and closes it on stop, failure or unmount.
  useEffect(() => {
    if (!conn) return
    const { channel, pc } = conn
    channel.addEventListener("message", (e: MessageEvent) => onMessage(conn, e.data))
    channel.addEventListener("close", () => onLost(conn))
    pc.addEventListener("connectionstatechange", () => {
      if (pc.connectionState === "failed") onLost(conn)
    })
    return () => close(conn)
  }, [conn])

  // Ends the session when nothing has moved for IDLE_MS: every event that
  // changes the state, from either side, restarts the timer.
  useEffect(() => {
    if (!conn) return
    const timer = setTimeout(onIdle, IDLE_MS)
    return () => clearTimeout(timer)
  }, [conn, state])

  const tool = state.tools.at(-1)
  return {
    status: state.status,
    error: state.error,
    activity: tool ? describeTool(tool.name, tool.argsJson) : null,
    partial: state.partial,
    micOn,
    level: () => {
      const meter = state.status === "speaking" ? conn?.meters?.reply : conn?.meters?.mic
      return meter ? loudness(meter) : 0
    },
    startVoice,
    sendText,
    stop,
  }
}
