# Coach: a saved chat with a voice mode

Design for M6 (issue #19), extended with voice. Written 2026-12-02.

## First build: a minimal prototype

The owner asked (2026-12-02) for a minimal prototype first, to avoid adding much code before the idea is proven. The rest of this document is the fuller design it grows into; where the two differ, this section wins for the first build.

**One PR, one path.** Typed and spoken turns both go through the same OpenAI Realtime session, so there is one conversation engine instead of two.

Built now:

- `ai-coach` gains one action, `voice-session`, that mints the short-lived Realtime secret from the stored key. Nothing else in the function changes: no `ai@7` upgrade, no streaming, no tool pass-through.
- `src/features/coach/`: the five read-only lookups (`tools.ts`), the fixed brief, `useVoiceSession` with its pure event reducer, and the thread API and queries.
- `coach_threads` and `coach_messages`, as designed below.
- `/coach` (new conversation), a plain thread list, `/coach/$threadId`, and one dashboard card.
- Typing sends text into the live session and asks for a text-only reply (`output_modalities: ["text"]`), so typing works without speaking. If a Realtime connection cannot be opened without microphone permission, typing is offered only once the session is connected; the builder verifies which.
- English only: journal search uses the English text-search config and input transcription is set to English.
- Unit tests for the lookups' formatting and the event reducer; `bun run check` passes.

Left out of the prototype, each becoming an issue only if the prototype earns it:

- Typed chat on the provider chosen in Settings (the `ai@7` streaming path). In the prototype every answer comes from the Realtime model.
- Per-provider keys (#35). The prototype needs the active provider in Settings → AI to be OpenAI, and says so when it is not.
- Task due dates. The coach answers "what are my deadlines" from dates written in task text and reflections, and says that tasks carry no due date.
- GPT-Live, the idle cut-off beyond a simple three-minute timer, reconnect after the 60-minute limit, ADR-003, and the roadmap rewrite. The roadmap M6 text is updated only when the prototype is kept.

Prototype done means: on the installed iPhone app, tap Coach, tap the mic, ask "what are my most important to-dos this week?", hear an answer that used at least one lookup, interrupt it, type a follow-up, and find the whole thread the next day.

## Intent

One place, one tap from the dashboard, where the owner asks about anything in VanyaOS and gets an answer drawn from the whole history: which tasks keep getting carried, what to do this week, what is due, how to approach the next six months. It should work like ChatGPT: a saved chat you can type into, with a voice mode that listens, talks back, can be interrupted, and looks things up mid-conversation. It is used both sitting with the app open and walking hands-free.

## Goals

- A `/coach` section with saved threads. Typed and spoken turns land in the same thread.
- Voice mode: full spoken conversation with automatic end-of-speech detection and interruption.
- The coach can read everything: reflections, morning intentions and lived ratings, tasks and their completion history, goals, the active project, every retro area's doc and its versions, and metric and habit trends.
- History length does not matter: the model starts from a small brief and pulls the rest through lookups.
- One implementation of the lookups, used by typed chat and voice.

## Non-goals

- Writing anything. The coach suggests; it cannot add, complete or edit. (Roadmap M6: tools that write come later, each behind a confirm tap.)
- Embeddings or a vector store. (Roadmap M6: full-text search and date ranges first.)
- Voice with the screen locked or the app in the background. An installed web app loses the microphone there; a native shell would be a separate project.
- Separate coach personas per retro area. "Talking to a coach" means the assistant reads that area's doc and history.
- Voice on a provider other than OpenAI.

## Anti-goals

- A chat box, transcript or form on the dashboard. It gets one entry point.
- The provider key reaching the browser, or journal content or keys in Edge Function logs.
- Two copies of the lookup code (one for typed, one for voice).
- A voice mode that pauses for seconds before speaking. That was the reason for rejecting the relay approach.

## Constraints

- Bring-your-own keys in `ai_settings`, read only by `ai-coach` under the caller's JWT. No service role.
- Every read goes through the signed-in user's Supabase client, so RLS limits it.
- Archive, never hard-delete, threads.
- Repo conventions: `docs/conventions/react.md`, feature folders, generated DB types, less code first.
- `ai-coach` currently pins `ai@5` and makes one non-streaming `generateText` call. Latest is `ai@7` (checked 2026-12-02: `ai` 7.0.187, `@ai-sdk/openai` 4.0.127, `@ai-sdk/anthropic` 4.0.113, `@ai-sdk/google` 4.0.130).

## Approaches

**A. A live speech model (chosen by the owner).** The browser holds a WebRTC audio connection to OpenAI's realtime model. End-of-speech detection, interruption and sub-second replies are built in. Costs: voice needs an OpenAI key, voice minutes are priced above text, and the voice model is a separate and weaker thinker than the model chosen in Settings.

**B. A relay: transcribe, think, speak.** One model for typed and spoken, and it can be Claude. Rejected: a 2–5 second pause before it speaks, and end-of-speech detection and interruption would be ours to build.

**C. The browser's built-in speech.** Free. Rejected: unreliable in an installed iPhone app, robotic, cannot be interrupted.

The owner picked A, and has OpenAI, Google and Anthropic keys.

### Within A: which OpenAI product (builder's call, made here)

OpenAI documents two. The classic Realtime API (`/v1/realtime/*`, model `gpt-realtime-2.1`) and the newer GPT-Live (`/v1/live/sessions`, `gpt-live-1.1`), which can hand hard questions to a stronger backend model and bills a flat $0.05 per active minute.

**Use the classic Realtime API for the first version.** Everything this design needs is documented for it: app-defined function tools answered over the data channel, typed text into the session, a completed transcript per turn, and turn detection with interruption. For GPT-Live the docs read on 2026-12-02 do not state whether user speech interrupts output automatically, give transcripts only as fragments with no end-of-turn event, and do not confirm typed input. GPT-Live's backend delegation would fix the "weaker thinker" cost of approach A, so moving to it is filed as a follow-up issue. The voice code is kept in one hook and one Edge Function action so that swap stays small.

## Design

### Shape

```
Dashboard ──one tap──▶ /coach (a new, empty conversation)
                         │
        ┌────────────────┴─────────────────┐
     typed turn                         voice mode
        │                                   │
  ai-coach "chat" (streams,          ai-coach "voice-session"
  your chosen provider)              (mints a short-lived OpenAI secret)
        │                                   │
        │                             browser ⇄ OpenAI over WebRTC
        │                                   │
        └────── model asks for a lookup ────┘
                         │
              src/features/coach/tools.ts
              (browser, signed-in Supabase client, RLS)
                         │
                 coach_threads / coach_messages
```

### Lookups run in the browser, once

The roadmap says tools run on the server inside `ai-coach`. This design moves them to the browser, and the M6 text in `docs/ROADMAP.md` changes to match.

Why: in voice mode the model's function calls arrive in the browser on the WebRTC data channel, so the browser has to answer them. Running the typed chat's lookups in the browser too gives one implementation, in `src/features/coach/tools.ts`, that reuses code the app already has (`features/retro/intake.ts`, `features/trends/api.ts`, `features/tasks/api.ts`, `features/retro/api.ts`) and is tested in Vitest. The roadmap's reason for the server was RLS; the browser's Supabase client is the same signed-in user under the same RLS.

Each tool is a name, a description, a JSON Schema for its arguments, and an async function returning a compact text result. All are read-only.

| Tool | Returns |
|---|---|
| `get_days(from, to)` | Each day in the range: intention, lived rating, reflection, wellness score. Reuses the intake fetch and formatting. |
| `search_journal(query)` | Days whose reflection or intention matches, with dates and a snippet. Postgres full-text search through PostgREST (`websearch` type). No new index: one user's rows. |
| `get_tasks(status, since?)` | Open tasks with scope, size, age in days and due date; or tasks completed since a date. |
| `get_retro(area, version?)` | An area's current doc, or a listed earlier version, with the list of version dates. |
| `get_trends(from, to)` | Per metric and per habit: weekly averages or completion rates over the range. Built from `loadTrendSeries`. |

Every tool caps its output so no single call can flood the model: `get_days` returns at most 45 days per call and says so when it cut the range; `search_journal` at most 20 hits; `get_trends` switches from weekly to monthly buckets past 26 weeks. Exact caps are the builder's to tune.

### The fixed brief

Built in the browser from queries the dashboard already loads, and sent as the system prompt (typed) or session instructions (voice): today's date, today's intention, goals with progress and notes, open tasks on the board with their age and due date, the active project, and each retro area with its last-run date. Then instructions: look things up before answering, cite the dates an answer came from, never claim to have changed anything. In voice mode the instructions add: keep spoken answers short, offer the longer version on screen.

"Which tasks am I dragging my feet on" is answered from task age in the brief plus `get_tasks` and `search_journal`. Age means days since the task was created; moves between today, week and someday are not recorded. Removing a task hard-deletes it (deliberately, per `docs/conventions/react.md`), so the coach cannot see tasks that were dropped. Changing that is out of scope and becomes an issue. "The next six months" is answered by the model pulling every area's retro doc and long-range trends.

### Typed chat

`ai-coach` moves to `ai@7`. Its chat action accepts tool definitions, streams the response, and returns the model's tool calls rather than running them. The browser runs each call through `tools.ts`, sends the results back, and repeats until the model answers in text. Use the AI SDK's own client-side tool loop (`useChat` with client-executed tools) if it fits behind the Supabase function URL and auth header; otherwise a small hand-written loop over the stream. Builder verifies against the AI SDK 7 docs. Retros keep calling the same action without tools.

### Voice mode

- New `ai-coach` action `voice-session`: reads the caller's OpenAI key and calls `POST https://api.openai.com/v1/realtime/client_secrets` with the session config (`type: "realtime"`, model, voice, instructions, tools, input transcription on, `semantic_vad` turn detection). It returns the short-lived secret and its `expires_at`. Nothing is logged.
- The browser opens an `RTCPeerConnection`, adds the microphone track, plays the remote audio track, and posts its SDP offer to `https://api.openai.com/v1/realtime/calls` with the short-lived secret.
- Before the first turn it loads the thread's recent turns into the session with `conversation.item.create`, so voice continues the thread. Cap at the last 20 turns.
- Function calls: on `response.output_item.done`/`response.done` with a `function_call` item, run the tool, send `conversation.item.create` with a `function_call_output` item and the matching `call_id`, then `response.create`.
- Transcripts: `conversation.item.input_audio_transcription.completed` gives the user's turn; `response.output_audio_transcript.done` gives the assistant's. Each completed turn is written to `coach_messages`. An interrupted assistant turn is saved as far as it was spoken.
- Interruption: on `input_audio_buffer.speech_started`, stop playback as the docs describe for WebRTC. Builder verifies what the server does automatically.
- Typing while in voice mode sends the text into the live session (`conversation.item.create` with `input_text`, then `response.create`).
- The screen is kept awake for the length of voice mode (Screen Wake Lock API). Sessions end at OpenAI's 60-minute limit; the UI says so and offers to reconnect.
- A session that hears no speech from either side for about three minutes ends itself, so a phone forgotten in a pocket stops billing. The thread shows that it ended and why.
- All of this lives in one hook, `useVoiceSession`, whose event handling is a pure reducer from data-channel events to thread messages and state (`connecting`, `listening`, `thinking`, `speaking`, `ended`, `error`).

Models: `gpt-realtime-2.1` by default. `gpt-realtime-2.1-mini` is about a third of the price; the choice is a constant, not a setting.

### The voice key

`ai_settings` holds one provider and one key today. Issue #35 (M8) already plans a key per provider with a pointer to the active one. Build #35 first instead of adding a one-off voice column: `voice-session` then reads the stored OpenAI key whichever provider is active for typed chat. With no OpenAI key stored the mic button explains what to add and links to Settings.

Voice sends the brief and lookup results to OpenAI even when the typed provider is Anthropic or Google. Settings says this next to the OpenAI key.

### Storage

```sql
coach_threads  (id, user_id, title, archived bool default false, created_at, updated_at)
coach_messages (id, thread_id → coach_threads, user_id, role check in ('user','assistant'),
                content text, spoken bool default false, created_at)
```

Owner-only RLS and explicit grants, following `retros` (including the parent-ownership check on insert). A thread's title is its first user message, trimmed. Lookup calls and results are not stored: a reopened thread shows the conversation, and the model looks things up again if asked. Threads are archived, never deleted.

### Screens

- **Dashboard:** one `NavCard`, "Coach", to `/coach`. No second control.
- **`/coach`:** a new, empty conversation with the text box and mic ready, as ChatGPT opens. The thread row is created with its first message, so empty threads never pile up. Speaking is two taps from the dashboard: the card, then the mic.
- **Threads** (a button in the header): the list, newest first. Tapping one opens `/coach/$threadId`.
- **`/coach/$threadId`:** a saved conversation, with the same text box and mic to continue it.

```
┌──────────────────────────────┐
│ ← Coach            Threads ☰ │
├──────────────────────────────┤
│        what slipped this week│
│ Two things. "Book dentist"   │
│ has been open 23 days …      │
│ (from 14 Nov, 21 Nov)        │
│                              │
│        🎤 and the six months?│
│ ▍speaking…                   │
├──────────────────────────────┤
│ [ Type a message…      ] (🎤)│
└──────────────────────────────┘
```

In voice mode the mic button becomes "End", a state line shows listening / thinking / speaking, and spoken turns appear in the thread as they complete, marked with a small mic. A lookup in progress shows as one muted line ("reading reflections, 1–30 Nov").

### Deadlines

Tasks have no due date today. A separate small change adds a nullable `due_on date` to `tasks` and a way to set it on the task board. It is independent of the coach and can be built in parallel; the coach reads the column once it exists.

## Delivery

Issue #19 is `size/l`. Split it into sub-issues, one PR each:

1. **Typed coach** — `ai@7` upgrade with streaming and tool pass-through; `coach_threads`/`coach_messages`; `features/coach` (tools, brief, thread UI); `/coach` routes; dashboard card; roadmap M6 text updated.
2. **Per-provider keys** — existing issue #35, pulled forward from M8. Independent of 1.
3. **Voice mode** — `voice-session` action; `useVoiceSession`; voice UI; ADR-003 recording the OpenAI-only voice choice. Depends on 1 and 2.
4. **Task due dates** — independent of the rest.
5. **Follow-up issue, not built now** — evaluate GPT-Live with backend delegation as the voice engine.

The "Blocked by #16" line on #19 is stale (the roadmap orders M6 before M7) and is removed.

## Done means

- Roadmap M6 DoD, typed: ask "what are my most important to-dos this week?" and get an answer that weighs goals against the board and names something from past reflections that slipped, with dates. Ask a follow-up in the same thread and find the thread the next day.
- Voice, on the installed iPhone app: tap the mic, ask the same question aloud, hear an answer that used at least one lookup; interrupt it mid-sentence and have it stop and listen; end the session and find both spoken turns in the thread. Then type a follow-up in that thread.
- With only an Anthropic key stored, typed chat works and the mic explains what is missing.
- `bun run check` and `bun run test` pass; tools and the voice event reducer have unit tests.

## Left to the builder

- AI SDK 7 specifics: streaming format, client-side tool loop, how tool definitions pass through the function.
- Exact Realtime event names and session fields, re-checked against the docs at build time; the names above were read on 2026-12-02 and parts of those pages were summarised rather than read verbatim.
- Whether one tap from the dashboard can open the microphone on iOS without a second tap. If not, the second tap is acceptable.
- Output caps per tool, the system prompt wording, the voice, and component breakdown.

## Calls made here that the owner did not make

- Lookups run in the browser, changing the roadmap's "tools run on the server".
- Classic Realtime API now, GPT-Live as a follow-up.
- Issue #35 (a key per provider) is pulled forward and built before voice, instead of a one-off voice key column.
- The Coach card opens a new, empty conversation; saved threads are one tap further.
- A voice session ends itself after about three minutes of silence.
- The coach stays blind to tasks that were removed.
- Lookup calls are not saved in threads.
- "Coaches" means retro areas, with no personas.
- Due dates are a separate change, not part of the coach.
- Dashboard gets a single card that opens the chat, not a mic that starts voice directly.
