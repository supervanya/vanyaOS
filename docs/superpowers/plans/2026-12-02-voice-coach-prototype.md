# Voice Coach Prototype Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A `/coach` page, one tap from the dashboard, where the owner types or speaks to an assistant that looks things up in their history and whose conversations are saved as threads.

**Architecture:** Typed and spoken turns share one OpenAI Realtime session over WebRTC. `ai-coach` only mints a short-lived client secret; the browser holds the connection, answers the model's function calls with read-only lookups through the signed-in Supabase client, and writes each completed turn to `coach_messages`.

**Tech Stack:** React 19, TanStack Router + Query, Supabase (Postgres, RLS, one Deno Edge Function), OpenAI Realtime API (`gpt-realtime-2.1`) over WebRTC, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-02-voice-coach-design.md` — the section "First build: a minimal prototype" wins wherever it differs from the rest.

**Where execution diverged:** tasks ran sequentially, not in parallel. The `stopPlayback` effect was dropped: OpenAI truncates the output itself when the user talks over a reply on WebRTC. `sendText` returns `Promise<boolean>`. The reducer gained `local.connecting` and `local.typed` events and a `respond` effect, so a reply is requested only when no response is in flight and no lookup is pending. `VoiceState` tracks the pending tool calls (`tools`) instead of an `activity` string; the hook derives `activity` from the newest one.

## Global Constraints

- No new npm dependencies. `ai-coach` keeps `ai@5`; only one action is added to it.
- Read `AGENTS.md` and `docs/conventions/react.md` before writing code. Imports cross folders through `@/…`; no `../`.
- Everything from outside the program is `unknown` until checked with `isRecord()`/`oneOf()` from `@/lib/parse`: data-channel events, function-call arguments, the Edge Function response. No `as` casts on it.
- Read-only: no tool, and nothing in the coach, writes anything except `coach_threads` and `coach_messages`.
- Never log request bodies, keys, the client secret or journal content, in the Edge Function or the browser.
- The provider key never reaches the browser; only the short-lived Realtime secret does.
- English only: full-text search uses the `english` config; input transcription language is `en`.
- Threads are archived, never deleted. The prototype has no archive UI.
- Model `gpt-realtime-2.1`, voice `marin`, transcription model `gpt-transcribe`, turn detection `semantic_vad`. Each is a named constant.
- Realtime endpoint paths, event names and session field names below were read from OpenAI's docs on 2026-12-02, partly from summaries. Before coding against them, confirm each against https://developers.openai.com/api/docs/guides/realtime-conversations and https://developers.openai.com/api/docs/guides/voice-webrtc?voice-api=realtime and use what the docs say.
- Least code: reuse `features/retro/intake.ts`, `features/trends/*`, `features/tasks/api.ts`, `features/retro/api.ts`, `components/Markdown.tsx`, `components/PageHeader.tsx`. No helper or abstraction for a single use.

## Execution

Tasks 1–4 touch disjoint files and depend only on the interfaces written here, so they run in parallel. Task 5 wires them together. Task 6 verifies. While tasks run in parallel, implementers do not commit and touch only their task's files; the controller commits after each wave. `bun run knip` (part of `bun run check`) will flag exports that only a later task consumes — that is expected until Task 5 and is the only allowed `check` failure.

## Review Focus

- The user's transcript for a spoken turn arrives after the assistant has already started replying → the thread still reads user turn, then assistant turn. (Task 4)
- A lookup throws, the model names a tool that does not exist, or its arguments are not valid JSON → the model receives an error string and the session carries on. (Task 3)
- The provider in Settings is not OpenAI, or the microphone is refused → status `error` with a sentence saying what to do; never stuck on `connecting`. (Task 4, shown in Task 5)
- The owner interrupts the assistant mid-sentence → what was spoken so far is saved as the assistant turn, not dropped. (Task 4)
- The model asks for two years of days in one call → at most 45 days come back, with a line saying the range was cut and what to ask for next. (Task 3)

---

### Task 1: Thread storage

**Files:**
- Create: `supabase/migrations/20261202120000_coach_threads.sql`
- Modify: `src/lib/database.types.ts` (generated — `bun run db:types`, never by hand)
- Create: `src/features/coach/api.ts`, `src/features/coach/queries.ts`
- Test: `src/features/coach/api.test.ts`

**Interfaces:**
- Produces:

```ts
// src/features/coach/api.ts
export type CoachThread = { id: string; title: string; updatedAt: string }
export type CoachMessage = {
  id: string
  role: "user" | "assistant"
  content: string
  spoken: boolean
  createdAt: string // ISO
}
/** First user message, whitespace collapsed, cut to 60 characters. */
export function threadTitle(text: string): string
/** Unarchived threads, most recently updated first. */
export async function listThreads(): Promise<CoachThread[]>
/** Oldest first. An unknown thread id returns []. */
export async function listMessages(threadId: string): Promise<CoachMessage[]>
/** Creates the thread on its first message (existing title is kept), then inserts the message. */
export async function addMessage(threadId: string, message: CoachMessage, title: string): Promise<void>

// src/features/coach/queries.ts
export const coachThreadsQuery // queryKey ["coach", "threads"]
export const coachMessagesQuery: (threadId: string) => … // queryKey ["coach", "messages", threadId]
```

- [ ] **Step 1: Write the migration.** Tables as in the spec's Storage section: `coach_threads (id uuid pk default gen_random_uuid(), user_id uuid not null references auth.users default auth.uid(), title text not null, archived boolean not null default false, created_at, updated_at timestamptz not null default now())` and `coach_messages (id uuid pk, thread_id uuid not null references coach_threads on delete cascade, user_id … default auth.uid(), role text not null check (role in ('user','assistant')), content text not null, spoken boolean not null default false, created_at timestamptz not null default now())`. Index `coach_messages (thread_id, created_at)`. Explicit `grant select, insert, update, delete … to authenticated`, RLS on both, owner policies copied from `retros` in `20260808033856_byo_ai_retros.sql` including the parent-ownership `exists` check on `coach_messages`. A trigger on `coach_messages` insert sets the parent thread's `updated_at = now()`.
- [ ] **Step 2: Apply it to the local stack and regenerate types.** Run `bunx supabase status` (start the stack with `bunx supabase start` if it is down), `bunx supabase migration up`, `bun run db:types`. Expected: `database.types.ts` gains both tables and nothing else changes. If Docker is unavailable, stop and report it — do not hand-edit the generated file.
- [ ] **Step 3: Write the failing test** for `threadTitle`:

```ts
expect(threadTitle("  what   slipped\nthis week? ")).toBe("what slipped this week?")
expect(threadTitle("x".repeat(80))).toHaveLength(60)
expect(threadTitle("   ")).toBe("New conversation")
```

- [ ] **Step 4:** Run `bun run test src/features/coach/api.test.ts` — FAIL, `threadTitle` not defined.
- [ ] **Step 5: Implement `api.ts` and `queries.ts`** to the interfaces above. `addMessage` upserts the thread with `ignoreDuplicates: true` on `id`, then inserts the message with its client-made `id` and `created_at`. Narrow `role` with `oneOf`.
- [ ] **Step 6:** Run the test — PASS. Run `bun run typecheck` — clean.

### Task 2: The `voice-session` action

**Files:**
- Modify: `supabase/functions/ai-coach/index.ts`
- Modify: `src/features/ai/api.ts`

**Interfaces:**
- Produces:

```ts
// src/features/ai/api.ts
/** Mints a short-lived OpenAI Realtime client secret for a browser WebRTC session. */
export async function createVoiceSession(instructions: string, tools: readonly object[]): Promise<string>
```

Edge Function contract: `{ action: "voice-session", instructions: string, tools: object[] }` → `200 { clientSecret: string }`. Errors use the existing `{ error }` shape: `400` with exactly `Voice needs OpenAI as the provider in Settings → AI.` when the stored provider is not `openai`; `400` with the existing "No AI provider configured" message when there is no row; `502` with the provider's message when OpenAI rejects the call.

- [ ] **Step 1: Add the action** before the default chat branch. It reads the stored settings with the existing `stored()`, then `POST https://api.openai.com/v1/realtime/client_secrets` with `Authorization: Bearer <stored key>` and body

```json
{ "session": { "type": "realtime", "model": "gpt-realtime-2.1", "instructions": "…", "tools": [],
  "audio": { "input": { "transcription": { "model": "gpt-transcribe", "language": "en" },
                        "turn_detection": { "type": "semantic_vad" } },
             "output": { "voice": "marin" } } } }
```

Confirm the field names for input transcription and turn detection against the docs first. Return the response's `value` as `clientSecret`. Add the action to the header comment's action list and the `Body` type. No logging.
- [ ] **Step 2: Add `createVoiceSession`** to `src/features/ai/api.ts` using the existing private `invokeCoachFunction`; throw `ai-coach returned no client secret` when `clientSecret` is not a string.
- [ ] **Step 3: Verify.** `bun run typecheck` clean. If the local stack is running, `bunx supabase functions serve ai-coach` and call the action with a signed-in JWT whose `ai_settings` row has a non-OpenAI provider: expect the exact 400 message above. Report whether this ran.

### Task 3: Lookups and the brief

**Files:**
- Create: `src/features/coach/tools.ts`, `src/features/coach/brief.ts`
- Modify: `src/features/tasks/api.ts` (add `createdAt: string` to `Task`, select `created_at`, set it in `newTask`), `src/features/retro/intake.ts` (let the fetch take an end date so `get_days` reuses `formatIntakeSignal`)
- Test: `src/features/coach/tools.test.ts`, `src/features/coach/brief.test.ts`

**Interfaces:**
- Produces:

```ts
// src/features/coach/tools.ts
export type CoachTool = { type: "function"; name: string; description: string; parameters: Record<string, unknown> }
export const COACH_TOOLS: CoachTool[]
/** Runs one lookup. Never throws: failures come back as text starting "Error: ". */
export async function runCoachTool(name: string, argsJson: string): Promise<string>
/** One short line for the UI while a lookup runs, e.g. "reading reflections, 1–30 Nov". */
export function describeToolCall(name: string, argsJson: string): string

// src/features/coach/brief.ts
/** Instructions plus the fixed brief, sent as the session's instructions. */
export async function buildBrief(queryClient: QueryClient): Promise<string>
```

The five tools (names and arguments are fixed; all dates `YYYY-MM-DD`):

| Name | Arguments | Result |
|---|---|---|
| `get_days` | `from`, `to` | `formatIntakeSignal` output for the range. At most 45 days: a longer range returns the most recent 45 and ends with `(range cut to 45 days from <date>; ask again for earlier dates)`. |
| `search_journal` | `query` | Up to 20 days, newest first, whose `reflection` or `intention` matches (PostgREST `wfts(english)`); each line `- <date>: <snippet up to 240 chars>`. `(no matches)` when empty. |
| `get_tasks` | `status` (`open` \| `completed`), `since?` | Open: every open task with scope, size and age in days, oldest first. Completed: tasks completed on or after `since` (default 30 days ago) with completion date. |
| `get_retro` | `area`, `version?` | `area` matches a retro area's key or label, case-insensitive. Returns the newest doc, or the newest version on or before the `version` date, followed by the list of version dates. Unknown area → `Error: no area "<x>". Areas: <labels>`. |
| `get_trends` | `from`, `to` | Per metric: average per bucket; per habit: completion rate per bucket, built from `loadTrendSeries` and `bucketize`. Weekly buckets up to 26 weeks, monthly beyond. |

The brief, in this order: `COACH_INSTRUCTIONS` (look things up before answering; give the dates an answer came from; never claim to have changed anything; tasks carry no due date, say so when asked for deadlines; keep spoken answers short and offer detail on request), today's date, today's morning intention, goals with progress and note, open tasks with scope, size and age, the project in progress, each unarchived retro area with its last-run date. Data comes from `configQuery`, `tasksQuery`, `projectsQuery`, `retroAreasQuery`, `latestRetroDatesQuery` and `morningQuery(defaultEntryDate())` through `queryClient.ensureQueryData`. Split a pure `formatBrief(data, today)` from the fetching so it is testable.

- [ ] **Step 1: Write the failing tests.** Mock `@/lib/supabaseClient` or the feature `api.ts` modules, never the network.

```ts
// tools.test.ts
it("returns an error string for an unknown tool", async () => {
  expect(await runCoachTool("drop_tables", "{}")).toBe('Error: unknown tool "drop_tables"')
})
it("returns an error string for arguments that are not JSON", async () => {
  expect(await runCoachTool("get_days", "{from:")).toMatch(/^Error: /)
})
it("returns an error string when a lookup throws", async () => {
  // listTasks mocked to reject with new Error("offline")
  expect(await runCoachTool("get_tasks", '{"status":"open"}')).toBe("Error: offline")
})
it("cuts get_days to the most recent 45 days and says so", async () => {
  const out = await runCoachTool("get_days", '{"from":"2025-01-01","to":"2026-12-02"}')
  // the mocked fetch must have been asked for 2026-10-19 … 2026-12-02
  expect(out).toContain("(range cut to 45 days from 2026-10-19; ask again for earlier dates)")
})
it("lists open tasks oldest first with their age", …) // two tasks created 23 and 2 days before a fixed "today"
it("every tool has a JSON Schema with its required arguments", …) // COACH_TOOLS names equal the table above

// brief.test.ts
it("formats the brief sections in order", …) // snapshot-free: assert index order of "Today", "Goals", "Open tasks", "Project", "Retro areas"
it("says so when there are no goals or tasks", …)
```

- [ ] **Step 2:** Run `bun run test src/features/coach` — FAIL.
- [ ] **Step 3: Implement** `tools.ts`, `brief.ts` and the two small modifications. Tool arguments are parsed as `unknown` and checked. Take "today" as a parameter in the pure functions.
- [ ] **Step 4:** Run the tests — PASS. Run `bun run test` — the existing task, intake and trends tests still pass. `bun run typecheck` clean.

### Task 4: The voice session

**Files:**
- Create: `src/features/coach/voice.ts` (pure), `src/features/coach/useVoiceSession.ts`
- Test: `src/features/coach/voice.test.ts`

**Interfaces:**
- Consumes (passed in as options, so this task imports nothing from Tasks 1–3).
- Produces:

```ts
// src/features/coach/voice.ts
export type VoiceStatus = "idle" | "connecting" | "listening" | "thinking" | "speaking" | "error"
export type VoiceTurn = { role: "user" | "assistant"; content: string; spoken: boolean; at: string } // at: ISO
export type VoiceState = { status: VoiceStatus; error: string | null; activity: string | null; partial: string /* … */ }
export type VoiceEffect =
  | { type: "turn"; turn: VoiceTurn }
  | { type: "tool"; callId: string; name: string; argsJson: string }
  | { type: "stopPlayback" }
export const initialVoiceState: VoiceState
/** `event` is a parsed data-channel message, or a local event `{ type: "local.connected" | "local.failed" | "local.stopped" | "local.toolDone", … }`. */
export function reduceVoiceEvent(state: VoiceState, event: unknown, now: string): { state: VoiceState; effects: VoiceEffect[] }

// src/features/coach/useVoiceSession.ts
export function useVoiceSession(options: {
  getSecret: () => Promise<string>
  history: VoiceTurn[] // loaded into the session before the first turn; last 20 are used
  runTool: (name: string, argsJson: string) => Promise<string>
  describeTool: (name: string, argsJson: string) => string
  onTurn: (turn: VoiceTurn) => void
}): {
  status: VoiceStatus
  error: string | null
  activity: string | null // the lookup in progress, from describeTool
  partial: string // the assistant's reply as it streams
  micOn: boolean
  startVoice: () => Promise<void> // connects if needed, then opens the microphone
  sendText: (text: string) => Promise<void> // connects if needed (no microphone), asks for a text-only reply
  stop: () => void
}
```

Behaviour the reducer pins:

- A user turn's `at` is the time its speech stopped (`input_audio_buffer.speech_stopped`/`committed`, keyed by `item_id`), not the time its transcript arrived, so a late transcript still sorts before the reply.
- `conversation.item.input_audio_transcription.completed` → `turn` effect, role `user`, `spoken: true`. An empty transcript emits nothing.
- `response.output_audio_transcript.delta` / `response.output_text.delta` → grow `partial`, status `speaking` / `thinking`.
- `response.done` → one `turn` effect for the assistant with the full text (`spoken` true for audio, false for text), `partial` cleared. A response with status `cancelled` still emits the turn with what `partial` held; nothing is emitted when `partial` is empty.
- A completed `function_call` output item → `tool` effect, status `thinking`, `activity` set. `local.toolDone` clears `activity`.
- `input_audio_buffer.speech_started` while `speaking` → `stopPlayback` effect, status `listening`.
- An `error` event or `local.failed` → status `error` with its message. `local.failed` messages are passed through unchanged, so the Edge Function's "Voice needs OpenAI…" sentence reaches the screen; a refused microphone becomes `Microphone access was refused. Allow it in the browser's site settings.`
- Anything that is not a record with a string `type`, or an unknown `type` → state returned unchanged, no effects.

The hook owns the side effects: `RTCPeerConnection`, an `<audio>` element for the remote track, the `oai-events` data channel, the SDP exchange with `POST https://api.openai.com/v1/realtime/calls` (`Authorization: Bearer <secret>`, `Content-Type: application/sdp`), loading `history` with `conversation.item.create`, answering a `tool` effect (`conversation.item.create` with a `function_call_output` item, then `response.create`), typed input (`conversation.item.create` with `input_text`, then `response.create` with `output_modalities: ["text"]`), a Screen Wake Lock while the microphone is on, ending the session after 3 minutes with no speech from either side, and closing the connection and microphone on `stop` and on unmount. Check in the docs whether a session can connect without a microphone track (a receive-only audio transceiver); if it cannot, `sendText` opens the microphone muted and the task report says so.

- [ ] **Step 1: Write the failing reducer tests**, one per bullet above, with literal event objects. Include:

```ts
it("orders a late user transcript before the reply", () => {
  // speech_stopped(item u1) at T1 → response.done(assistant "Two things.") at T2 → transcription.completed(u1, "what slipped") at T3
  // collected turn effects, sorted by `at`, are [user "what slipped", assistant "Two things."]
})
it("saves an interrupted reply as far as it was spoken", …) // deltas "Two thi", then response.done status "cancelled" → assistant turn "Two thi"
it("passes a local failure message through", …) // local.failed "Voice needs OpenAI as the provider in Settings → AI."
it("ignores malformed events", …) // null, "x", {}, { type: 5 }, { type: "session.unknown" }
```

- [ ] **Step 2:** Run `bun run test src/features/coach/voice.test.ts` — FAIL.
- [ ] **Step 3: Implement `voice.ts`**, then `useVoiceSession.ts` around it with `useReducer`-style state. No `useEffect` except the unmount cleanup and the idle timer.
- [ ] **Step 4:** Run the tests — PASS. `bun run typecheck` and `bun run lint` clean.

### Task 5: Pages and the dashboard card

**Files:**
- Create: `src/routes/coach.index.tsx`, `src/routes/coach.$threadId.tsx`, `src/routes/coach.threads.tsx`
- Create: `src/features/coach/CoachConversation.tsx`
- Modify: `src/routes/index.tsx` (one `NavCard`), `src/routeTree.gen.ts` (generated — `bun run generate-routes`)
- Test: `src/features/coach/CoachConversation.test.tsx`

**Interfaces:**
- Consumes: everything produced by Tasks 1–4, exactly as written in their Interfaces blocks, plus `createVoiceSession` from `@/features/ai/api`.

- [ ] **Step 1: Routes.** `/coach` has no page of its own: `beforeLoad` redirects to `/coach/$threadId` with a fresh `crypto.randomUUID()` and `replace: true`, so a new conversation costs no row until its first message. `/coach/$threadId` loads `coachMessagesQuery(threadId)` in its loader and renders `<CoachConversation key={threadId} threadId={threadId} />`. `/coach/threads` loads `coachThreadsQuery` and lists threads newest first as links, with the date of last activity; empty state `No conversations yet.`
- [ ] **Step 2: Write the failing component test** with `useVoiceSession` and the coach `api` mocked:

```tsx
it("shows saved messages, the user's on the right", …)
it("sends typed text through sendText and clears the box", …)
it("saves a turn from onTurn with the thread title from the first user message", …) // addMessage called with (threadId, {role:"user",…}, "what slipped this week?")
it("shows the error and a link to Settings when status is error", …)
it("turns the mic button into End while the microphone is on", …)
```

- [ ] **Step 3: Implement `CoachConversation`.** Header via `PageHeader` with a `Threads` link. Messages from `useSuspenseQuery(coachMessagesQuery(threadId))`; assistant messages render through `components/Markdown`; spoken turns carry a small mic icon. Below them: the streaming `partial`, then one muted line for `activity`, then a status line while the microphone is on (`Listening…`, `Thinking…`, `Speaking…`). A text box with a send button, and a mic button (`aria-label="Start voice"`) that becomes `End` (`aria-label="End voice"`). `onTurn` appends the message to the query cache with `setQueryData`, calls `addMessage`, and invalidates `["coach", "threads"]`; a failed save shows a toast with `errorMessage(err)`. `getSecret` is `() => buildBrief(queryClient).then((brief) => createVoiceSession(brief, COACH_TOOLS))`. Scrolling to the newest message is the one allowed effect.
- [ ] **Step 4: Dashboard.** In `Navigation` in `src/routes/index.tsx`, add `<NavCard to="/coach" icon={<Mic size={16} className={ACCENT} />} label="Coach" />` directly above the Trends card. Nothing else on the dashboard changes.
- [ ] **Step 5:** `bun run generate-routes`, then `bun run test` — PASS, and `bun run check` — clean, with no knip findings left.

### Task 6: Verify

- [ ] `bun run check`, `bun run test`, `bun --bun run build` all pass.
- [ ] In the dev server: the dashboard shows the Coach card; it opens an empty conversation; with a non-OpenAI provider the error sentence and Settings link appear; `/coach/threads` lists threads.
- [ ] Report plainly what could not be checked here: a real voice round trip needs the owner's OpenAI key and microphone, and the iPhone check in the spec's "Prototype done means" is the owner's.
