import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { Mic, Send, Square } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { toast } from "sonner"

import { createVoiceSession } from "@/features/ai/api"
import { Markdown } from "@/components/Markdown"
import { PageHeader } from "@/components/PageHeader"
import { Button } from "@/components/ui/button"
import { useAutoGrow } from "@/hooks/useAutoGrow"
import { errorMessage } from "@/lib/errors"
import { cn } from "@/lib/utils"
import { addMessage, threadTitle, type CoachMessage } from "./api"
import { buildBrief } from "./brief"
import { coachMessagesQuery, coachThreadsQuery } from "./queries"
import { COACH_TOOLS, describeToolCall, runCoachTool } from "./tools"
import type { VoiceStatus, VoiceTurn } from "./voice"
import { useVoiceSession } from "./useVoiceSession"
import { VoiceOrb, type OrbMode } from "./VoiceOrb"

const ORB_MODE: Partial<Record<VoiceStatus, OrbMode>> = {
  listening: "you",
  thinking: "thinking",
  speaking: "assistant",
}

export function CoachConversation({ threadId }: { threadId: string }) {
  const queryClient = useQueryClient()
  const messagesQuery = coachMessagesQuery(threadId)
  const { data: messages } = useSuspenseQuery(messagesQuery)
  const [draft, setDraft] = useState("")
  const [sending, setSending] = useState(false)
  const draftRef = useAutoGrow(draft)
  const endRef = useRef<HTMLDivElement>(null)

  async function saveTurn(turn: VoiceTurn) {
    const message: CoachMessage = {
      id: crypto.randomUUID(),
      role: turn.role,
      content: turn.content,
      spoken: turn.spoken,
      createdAt: turn.at,
    }
    const saved = queryClient.getQueryData(messagesQuery.queryKey) ?? []
    // A spoken user turn can arrive after the reply to it, so keep time order.
    queryClient.setQueryData(
      messagesQuery.queryKey,
      [...saved, message].toSorted((a, b) => a.createdAt.localeCompare(b.createdAt)),
    )
    const firstUserText = saved.find((m) => m.role === "user")?.content ?? turn.content
    try {
      await addMessage(threadId, message, threadTitle(firstUserText))
    } catch (err) {
      queryClient.setQueryData(messagesQuery.queryKey, (list) =>
        list?.filter((m) => m.id !== message.id),
      )
      toast.error(errorMessage(err))
      return
    }
    await queryClient.invalidateQueries({ queryKey: coachThreadsQuery.queryKey })
  }

  const voice = useVoiceSession({
    getSecret: () =>
      buildBrief(queryClient).then((brief) => createVoiceSession(brief, COACH_TOOLS)),
    history: messages.map((m) => ({
      role: m.role,
      content: m.content,
      spoken: m.spoken,
      at: m.createdAt,
    })),
    runTool: runCoachTool,
    describeTool: describeToolCall,
    onTurn: (turn) => void saveTurn(turn),
  })

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" })
  }, [messages.length, voice.partial])

  async function send() {
    const text = draft.trim()
    if (!text || sending) return
    setSending(true)
    // Keep the text when it could not be sent, so it can be sent again; keep
    // anything typed while waiting.
    const sent = await voice.sendText(text)
    setSending(false)
    if (sent) setDraft((current) => (current.trim() === text ? "" : current))
  }

  const orbMode = voice.micOn ? ORB_MODE[voice.status] : undefined

  return (
    <>
      <PageHeader label="Assistant">
        <Link to="/coach/threads" className="text-xs text-muted-foreground hover:text-foreground">
          Threads
        </Link>
      </PageHeader>

      <div className="mt-4 flex flex-col gap-3">
        {messages.map((m) =>
          m.role === "user" ? (
            <div
              key={m.id}
              className="ml-auto flex max-w-[85%] items-start gap-1.5 rounded-lg bg-input/40 px-3 py-2 text-[13px] whitespace-pre-wrap"
            >
              {m.spoken && <Mic size={11} className="mt-1 shrink-0 text-muted-foreground" />}
              {m.content}
            </div>
          ) : (
            <div key={m.id} className="flex items-start gap-1.5 text-[13px]">
              {m.spoken && <Mic size={11} className="mt-1 shrink-0 text-muted-foreground" />}
              <Markdown>{m.content}</Markdown>
            </div>
          ),
        )}
        {voice.partial && (
          <div className="text-[13px]">
            <Markdown>{voice.partial}</Markdown>
          </div>
        )}
        {voice.activity && <p className="text-xs text-muted-foreground">{voice.activity}</p>}
        {voice.status === "connecting" && (
          <p className="text-xs text-muted-foreground">Connecting…</p>
        )}
        {voice.status === "error" && (
          <div className="text-xs text-destructive">
            <p>{voice.error}</p>
            <Link to="/settings" className="underline">
              Settings
            </Link>
          </div>
        )}
        <div ref={endRef} />
      </div>

      <div className="sticky bottom-0 mt-4 bg-background pb-3">
        {orbMode && <VoiceOrb mode={orbMode} getLevel={voice.level} />}
        <div className="flex items-end gap-2">
          <textarea
            ref={draftRef}
            aria-label="Message"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void send()
              }
            }}
            rows={1}
            placeholder="Message your assistant…"
            className={cn(
              "max-h-40 min-w-0 flex-1 resize-none overflow-y-auto rounded-lg border border-input",
              "bg-input/30 p-2.5 text-[13px] outline-none focus-visible:border-ring",
            )}
          />
          <Button
            size="icon"
            variant="outline"
            aria-label="Send"
            disabled={sending}
            onClick={() => void send()}
          >
            <Send />
          </Button>
          {voice.micOn ? (
            <Button size="icon" variant="destructive" aria-label="End voice" onClick={voice.stop}>
              <Square />
            </Button>
          ) : (
            <Button size="icon" aria-label="Start voice" onClick={() => void voice.startVoice()}>
              <Mic />
            </Button>
          )}
        </div>
      </div>
    </>
  )
}
