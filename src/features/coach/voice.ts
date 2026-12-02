// The voice session as a pure state machine: OpenAI Realtime data-channel
// events, and the hook's own `local.*` events, go in; the state to show and the
// effects for the hook to carry out come out. Time comes in as `now`.

import { errorMessage } from "@/lib/errors"
import { isRecord } from "@/lib/parse"

export type VoiceStatus = "idle" | "connecting" | "listening" | "thinking" | "speaking" | "error"

export type VoiceTurn = {
  role: "user" | "assistant"
  content: string
  spoken: boolean
  /** ISO timestamp */
  at: string
}

type ToolCall = { callId: string; name: string; argsJson: string }

export type VoiceState = {
  status: VoiceStatus
  error: string | null
  /** The assistant's reply so far. */
  partial: string
  /** Whether `partial` is the transcript of spoken audio. */
  spoken: boolean
  /** Lookups the model is waiting on, oldest first. */
  tools: ToolCall[]
  /** When each user utterance ended, by item id, until its transcript arrives. */
  speechEnded: Record<string, string>
  /** A response is running: the server refuses another until it is done. */
  responding: boolean
  /** A reply to ask for once no response is running and no lookup is pending. */
  owed: Modality | null
}

type Modality = "text" | "audio"

export type VoiceEffect =
  | { type: "turn"; turn: VoiceTurn }
  | ({ type: "tool" } & ToolCall)
  | { type: "respond"; modality: Modality }

type Result = { state: VoiceState; effects: VoiceEffect[] }

export const initialVoiceState: VoiceState = {
  status: "idle",
  error: null,
  partial: "",
  spoken: false,
  tools: [],
  speechEnded: {},
  responding: false,
  owed: null,
}

const MIC_REFUSED = "Microphone access was refused. Allow it in the browser's site settings."

/** `event` is a parsed data-channel message, or a local event `{ type: "local.connecting" | "local.connected" | "local.failed" | "local.stopped" | "local.typed" | "local.toolDone", … }`. */
export function reduceVoiceEvent(state: VoiceState, event: unknown, now: string): Result {
  const unchanged: Result = { state, effects: [] }
  if (!isRecord(event)) return unchanged

  switch (event.type) {
    case "local.connecting":
      return { state: { ...initialVoiceState, status: "connecting" }, effects: [] }

    case "local.connected":
      return { state: { ...state, status: "listening" }, effects: [] }

    case "local.failed": {
      const refused = isRecord(event.error) && event.error.name === "NotAllowedError"
      const error = refused ? MIC_REFUSED : errorMessage(event.error)
      return endReply({ ...initialVoiceState, status: "error", error }, state, now)
    }

    case "local.stopped":
      return endReply(initialVoiceState, state, now)

    case "local.typed": {
      if (typeof event.text !== "string") return unchanged
      const turn: VoiceTurn = { role: "user", content: event.text, spoken: false, at: now }
      return requestReply({
        state: { ...state, status: "thinking", owed: "text" },
        effects: [{ type: "turn", turn }],
      })
    }

    case "local.toolDone": {
      const tools = state.tools.filter((tool) => tool.callId !== event.callId)
      const owed = state.owed ?? (event.modality === "text" ? "text" : "audio")
      return requestReply({ state: { ...state, tools, owed }, effects: [] })
    }

    // Over WebRTC the server stops and truncates a reply the user talks over.
    case "input_audio_buffer.speech_started":
      return { state: { ...state, status: "listening" }, effects: [] }

    // A transcript can arrive after the reply: the turn is dated by when the
    // speech ended, so it still sorts first.
    case "input_audio_buffer.speech_stopped":
    case "input_audio_buffer.committed": {
      if (typeof event.item_id !== "string") return unchanged
      const ended = state.speechEnded[event.item_id] ?? now
      const speechEnded = { ...state.speechEnded, [event.item_id]: ended }
      return { state: { ...state, status: "thinking", speechEnded }, effects: [] }
    }

    case "conversation.item.input_audio_transcription.completed": {
      const { item_id: itemId, transcript } = event
      if (typeof itemId !== "string" || typeof transcript !== "string") return unchanged
      const { [itemId]: ended, ...speechEnded } = state.speechEnded
      const next = { ...state, speechEnded }
      if (!transcript.trim()) return { state: next, effects: [] }
      const turn: VoiceTurn = { role: "user", content: transcript, spoken: true, at: ended ?? now }
      return { state: next, effects: [{ type: "turn", turn }] }
    }

    case "response.output_audio_transcript.delta":
    case "response.output_text.delta": {
      if (typeof event.delta !== "string") return unchanged
      const spoken = event.type === "response.output_audio_transcript.delta"
      const partial = state.partial + event.delta
      return {
        state: { ...state, partial, spoken, status: spoken ? "speaking" : "thinking" },
        effects: [],
      }
    }

    case "response.output_item.done": {
      const { item } = event
      if (!isRecord(item) || item.type !== "function_call" || item.status !== "completed") {
        return unchanged
      }
      const { call_id: callId, name, arguments: argsJson } = item
      if (typeof callId !== "string" || typeof name !== "string" || typeof argsJson !== "string") {
        return unchanged
      }
      const tool = { callId, name, argsJson }
      return {
        state: { ...state, status: "thinking", responding: true, tools: [...state.tools, tool] },
        effects: [{ type: "tool", ...tool }],
      }
    }

    case "response.created":
      return { state: { ...state, responding: true }, effects: [] }

    // Spoken audio plays on after the response is done, until
    // output_audio_buffer.stopped; a lookup keeps the model thinking.
    case "response.done": {
      if (isRecord(event.response) && event.response.status === "failed") {
        const reason = isRecord(event.response.status_details)
          ? event.response.status_details.error
          : null
        const message = isRecord(reason) ? reason.message : null
        const error = typeof message === "string" ? message : "The reply failed."
        return endReply({ ...state, status: "error", error, responding: false }, state, now)
      }
      const status =
        state.tools.length > 0 || state.status === "speaking" ? state.status : "listening"
      return requestReply(endReply({ ...state, status, responding: false }, state, now))
    }

    case "output_audio_buffer.stopped":
      return state.status === "speaking"
        ? { state: { ...state, status: "listening" }, effects: [] }
        : unchanged

    case "error": {
      const message = isRecord(event.error) ? event.error.message : null
      const error = typeof message === "string" ? message : "The voice service reported an error."
      // The failed event may be our response request, which then never runs.
      return { state: { ...state, status: "error", error, responding: false }, effects: [] }
    }

    default:
      return unchanged
  }
}

// Saves the reply so far, even an interrupted one, as an assistant turn.
function endReply(next: VoiceState, prev: VoiceState, now: string): Result {
  const state = { ...next, partial: "", spoken: false }
  if (!prev.partial) return { state, effects: [] }
  const turn: VoiceTurn = { role: "assistant", content: prev.partial, spoken: prev.spoken, at: now }
  return { state, effects: [{ type: "turn", turn }] }
}

function requestReply({ state, effects }: Result): Result {
  if (!state.owed || state.responding || state.tools.length > 0) return { state, effects }
  return {
    state: { ...state, status: "thinking", responding: true, owed: null },
    effects: [...effects, { type: "respond", modality: state.owed }],
  }
}
