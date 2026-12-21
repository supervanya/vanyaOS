import { describe, expect, it } from "vitest"
import { initialVoiceState, reduceVoiceEvent, type VoiceEffect, type VoiceState } from "./voice"

const at = (second: number) => `2026-12-02T10:00:${String(second).padStart(2, "0")}.000Z`

// Feeds events in order, the i-th at second i, and collects every effect.
function run(events: unknown[], start: VoiceState = initialVoiceState) {
  let state = start
  const effects: VoiceEffect[] = []
  events.forEach((event, i) => {
    const result = reduceVoiceEvent(state, event, at(i))
    state = result.state
    effects.push(...result.effects)
  })
  return { state, effects }
}

const turns = (effects: VoiceEffect[]) =>
  effects.flatMap((effect) => (effect.type === "turn" ? [effect.turn] : []))

const audioDelta = (delta: string) => ({ type: "response.output_audio_transcript.delta", delta })
const textDelta = (delta: string) => ({ type: "response.output_text.delta", delta })
const responseDone = (status = "completed") => ({ type: "response.done", response: { status } })
const transcript = (itemId: string, text: string) => ({
  type: "conversation.item.input_audio_transcription.completed",
  item_id: itemId,
  transcript: text,
})
const responseCreated = { type: "response.created", response: { status: "in_progress" } }
const typed = (text: string) => ({ type: "local.typed", text })
const toolDone = (callId: string, modality = "text") => ({
  type: "local.toolDone",
  callId,
  modality,
})
const responds = (effects: VoiceEffect[]) => effects.filter((effect) => effect.type === "respond")
const functionCall = {
  type: "response.output_item.done",
  item: {
    type: "function_call",
    status: "completed",
    call_id: "call_1",
    name: "get_tasks",
    arguments: '{"status":"open"}',
  },
}

describe("reduceVoiceEvent", () => {
  it("orders a late user transcript before the reply", () => {
    const { effects } = run([
      { type: "input_audio_buffer.speech_stopped", item_id: "u1", audio_end_ms: 900 },
      audioDelta("Two things."),
      responseDone(),
      transcript("u1", "what slipped"),
    ])
    const sorted = turns(effects).toSorted((a, b) => a.at.localeCompare(b.at))
    expect(sorted.map((t) => [t.role, t.content])).toEqual([
      ["user", "what slipped"],
      ["assistant", "Two things."],
    ])
    expect(sorted[0]?.at).toBe(at(0))
  })

  it("dates a user turn by its commit when speech_stopped never came", () => {
    const { effects } = run([
      { type: "input_audio_buffer.committed", item_id: "u1" },
      transcript("u1", "hello"),
    ])
    expect(turns(effects)).toEqual([{ role: "user", content: "hello", spoken: true, at: at(0) }])
  })

  it("emits a spoken user turn for a transcript, and nothing for an empty one", () => {
    expect(turns(run([transcript("u1", "how was my week?")]).effects)).toEqual([
      { role: "user", content: "how was my week?", spoken: true, at: at(0) },
    ])
    expect(run([transcript("u2", "  ")]).effects).toEqual([])
  })

  it("streams a spoken reply into partial while speaking", () => {
    const { state } = run([audioDelta("Two "), audioDelta("things")])
    expect(state).toMatchObject({ partial: "Two things", status: "speaking" })
  })

  it("streams a text reply into partial while thinking", () => {
    const { state } = run([textDelta("Two "), textDelta("things")])
    expect(state).toMatchObject({ partial: "Two things", status: "thinking" })
  })

  it("saves a finished reply as one assistant turn, spoken or not", () => {
    const spoken = run([audioDelta("Two "), audioDelta("things."), responseDone()])
    expect(turns(spoken.effects)).toEqual([
      { role: "assistant", content: "Two things.", spoken: true, at: at(2) },
    ])
    expect(spoken.state.partial).toBe("")

    const written = run([textDelta("Two things."), responseDone()])
    expect(turns(written.effects)).toEqual([
      { role: "assistant", content: "Two things.", spoken: false, at: at(1) },
    ])
    expect(written.state).toMatchObject({ partial: "", status: "listening" })
  })

  it("saves nothing for a response without text", () => {
    expect(run([responseDone()]).effects).toEqual([])
    expect(run([responseDone("cancelled")]).effects).toEqual([])
  })

  it("saves an interrupted reply as far as it was spoken", () => {
    const { effects, state } = run([audioDelta("Two thi"), responseDone("cancelled")])
    expect(turns(effects)).toEqual([
      { role: "assistant", content: "Two thi", spoken: true, at: at(1) },
    ])
    expect(state.partial).toBe("")
  })

  it("keeps speaking after the response is done until the audio stops", () => {
    const done = run([audioDelta("Two things."), responseDone()])
    expect(done.state.status).toBe("speaking")
    expect(run([{ type: "output_audio_buffer.stopped" }], done.state).state.status).toBe(
      "listening",
    )
  })

  it("asks for a lookup and shows it until it is done", () => {
    const called = run([functionCall])
    expect(called.effects).toEqual([
      { type: "tool", callId: "call_1", name: "get_tasks", argsJson: '{"status":"open"}' },
    ])
    expect(called.state.status).toBe("thinking")
    expect(called.state.tools).toEqual([
      { callId: "call_1", name: "get_tasks", argsJson: '{"status":"open"}' },
    ])

    const answered = run([responseDone(), toolDone("call_1")], called.state)
    expect(answered.state.status).toBe("thinking")
    expect(answered.state.tools).toEqual([])
  })

  it("ignores a function call that did not complete", () => {
    const incomplete = { ...functionCall, item: { ...functionCall.item, status: "incomplete" } }
    expect(run([incomplete])).toEqual({ state: initialVoiceState, effects: [] })
  })

  it("asks for the reply to a lookup only once the response that called it is done", () => {
    const answered = run([responseCreated, functionCall, toolDone("call_1", "audio")])
    expect(responds(answered.effects)).toEqual([])
    expect(responds(run([responseDone()], answered.state).effects)).toEqual([
      { type: "respond", modality: "audio" },
    ])
  })

  it("asks for the reply to a lookup that finishes after its response", () => {
    const { effects } = run([responseCreated, functionCall, responseDone(), toolDone("call_1")])
    expect(responds(effects)).toEqual([{ type: "respond", modality: "text" }])
  })

  it("waits for every lookup of a response before asking for the reply", () => {
    const second = { ...functionCall, item: { ...functionCall.item, call_id: "call_2" } }
    const first = run([responseCreated, functionCall, second, responseDone(), toolDone("call_1")])
    expect(responds(first.effects)).toEqual([])
    expect(responds(run([toolDone("call_2")], first.state).effects)).toHaveLength(1)
  })

  it("asks for a text reply to typed text at once when nothing is running", () => {
    const { effects } = run([typed("hi"), typed("again")])
    expect(responds(effects)).toEqual([{ type: "respond", modality: "text" }])
  })

  it("asks for the reply to text typed during a response once it ends", () => {
    const busy = run([responseCreated, audioDelta("Two thi"), typed("what slipped?")])
    expect(responds(busy.effects)).toEqual([])
    expect(responds(run([responseDone()], busy.state).effects)).toEqual([
      { type: "respond", modality: "text" },
    ])
  })

  it("stops waiting on a response the server refused", () => {
    const { effects } = run([
      responseCreated,
      { type: "error", error: { message: "Conversation already has an active response." } },
      typed("hi"),
    ])
    expect(responds(effects)).toEqual([{ type: "respond", modality: "text" }])
  })

  it("listens when the user talks over the reply", () => {
    const { state, effects } = run([
      audioDelta("Two thi"),
      { type: "input_audio_buffer.speech_started", item_id: "u2" },
    ])
    expect(effects).toEqual([])
    expect(state.status).toBe("listening")
  })

  it("makes a new state for speech that starts while already listening", () => {
    const start = reduceVoiceEvent(initialVoiceState, { type: "local.connected" }, at(0)).state
    const { state } = reduceVoiceEvent(start, { type: "input_audio_buffer.speech_started" }, at(1))
    expect(state).not.toBe(start)
    expect(state.status).toBe("listening")
  })

  it("shows why a response failed, keeping what was said so far", () => {
    const failed = (status_details: unknown) => ({
      type: "response.done",
      response: { status: "failed", status_details },
    })
    const quota = run([textDelta("Hel"), failed({ error: { message: "Quota exceeded." } })])
    expect(quota.state).toMatchObject({
      status: "error",
      error: "Quota exceeded.",
      responding: false,
    })
    expect(turns(quota.effects)).toHaveLength(1)
    expect(run([failed(null)]).state).toMatchObject({ status: "error", error: "The reply failed." })
  })

  it("shows a server error", () => {
    const { state } = run([
      { type: "error", error: { type: "invalid_request_error", message: "Bad item." } },
    ])
    expect(state).toMatchObject({ status: "error", error: "Bad item." })
  })

  it("passes a local failure message through", () => {
    const message = "Voice needs OpenAI as the provider in Settings → AI."
    const { state } = run([{ type: "local.failed", error: new Error(message) }])
    expect(state).toMatchObject({ status: "error", error: message })
  })

  it("explains a refused microphone", () => {
    const refusal = new DOMException("Permission denied", "NotAllowedError")
    const { state } = run([{ type: "local.failed", error: refusal }])
    expect(state.error).toBe(
      "Microphone access was refused. Allow it in the browser's site settings.",
    )
  })

  it("connects, then listens", () => {
    const connecting = run([{ type: "local.failed", error: "x" }, { type: "local.connecting" }])
    expect(connecting.state).toEqual({ ...initialVoiceState, status: "connecting" })
    const connected = run([{ type: "local.connected" }], connecting.state)
    expect(connected.state.status).toBe("listening")
  })

  it("saves typed text as an unspoken user turn and waits for the reply", () => {
    const { state, effects } = run([typed("what slipped?")])
    expect(turns(effects)).toEqual([
      { role: "user", content: "what slipped?", spoken: false, at: at(0) },
    ])
    expect(state.status).toBe("thinking")
  })

  it("saves the reply so far when the session stops", () => {
    const { state, effects } = run([audioDelta("Two thi"), { type: "local.stopped" }])
    expect(turns(effects)).toEqual([
      { role: "assistant", content: "Two thi", spoken: true, at: at(1) },
    ])
    expect(state).toEqual(initialVoiceState)
  })

  it("ignores malformed events", () => {
    const busy = run([audioDelta("Two")]).state
    for (const event of [
      null,
      "x",
      {},
      { type: 5 },
      { type: "session.unknown" },
      { type: "response.output_text.delta" },
      { type: "conversation.item.input_audio_transcription.completed", item_id: "u1" },
    ]) {
      const result = reduceVoiceEvent(busy, event, at(9))
      expect(result.state).toBe(busy)
      expect(result.effects).toEqual([])
    }
  })
})
