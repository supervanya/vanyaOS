import { oneOf } from "@/lib/parse"
import { supabase } from "@/lib/supabaseClient"

export type CoachThread = { id: string; title: string; updatedAt: string }

const ROLES = ["user", "assistant"] as const

export type CoachMessage = {
  id: string
  role: (typeof ROLES)[number]
  content: string
  spoken: boolean
  createdAt: string
}

const TITLE_LENGTH = 60

/** First user message, whitespace collapsed, cut to 60 characters. */
export function threadTitle(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, TITLE_LENGTH) || "New conversation"
}

/** Unarchived threads, most recently updated first. */
export async function listThreads(): Promise<CoachThread[]> {
  const { data, error } = await supabase
    .from("coach_threads")
    .select("id, title, updated_at")
    .eq("archived", false)
    .order("updated_at", { ascending: false })
  if (error) throw error
  return data.map((t) => ({ id: t.id, title: t.title, updatedAt: t.updated_at }))
}

/** Oldest first. An unknown thread id returns []. */
export async function listMessages(threadId: string): Promise<CoachMessage[]> {
  const { data, error } = await supabase
    .from("coach_messages")
    .select("id, role, content, spoken, created_at")
    .eq("thread_id", threadId)
    .order("created_at")
  if (error) throw error
  return data.map((m) => ({
    id: m.id,
    role: oneOf(ROLES, m.role, "coach_messages.role"),
    content: m.content,
    spoken: m.spoken,
    createdAt: m.created_at,
  }))
}

/** Creates the thread on its first message (existing title is kept), then inserts the message. */
export async function addMessage(
  threadId: string,
  message: CoachMessage,
  title: string,
): Promise<void> {
  const thread = await supabase
    .from("coach_threads")
    .upsert({ id: threadId, title }, { onConflict: "id", ignoreDuplicates: true })
  if (thread.error) throw thread.error
  const { error } = await supabase.from("coach_messages").insert({
    id: message.id,
    thread_id: threadId,
    role: message.role,
    content: message.content,
    spoken: message.spoken,
    created_at: message.createdAt,
  })
  if (error) throw error
}
