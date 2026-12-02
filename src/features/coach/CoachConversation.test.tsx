// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import type { ReactNode } from "react"
import { toast } from "sonner"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { addMessage, type CoachMessage } from "./api"
import { CoachConversation } from "./CoachConversation"
import { coachMessagesQuery } from "./queries"
import { useVoiceSession } from "./useVoiceSession"

vi.mock("@/lib/supabaseClient", () => ({ supabase: {} }))
vi.mock("sonner", () => ({ toast: { error: vi.fn<(message: string) => void>() } }))
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}))
vi.mock("@/components/PageHeader", () => ({
  PageHeader: ({ children }: { children: ReactNode }) => <header>{children}</header>,
}))
vi.mock("@/features/ai/api", () => ({ createVoiceSession: vi.fn<() => void>() }))
vi.mock("./api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./api")>()),
  addMessage: vi.fn<typeof addMessage>(() => Promise.resolve()),
}))
vi.mock("./useVoiceSession", () => ({
  useVoiceSession: vi.fn<typeof import("./useVoiceSession").useVoiceSession>(),
}))

// jsdom has no canvas; the orb draws nothing without one.
vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null)

type Session = ReturnType<typeof useVoiceSession>
type Options = Parameters<typeof useVoiceSession>[0]

const sendText = vi.fn<Session["sendText"]>(() => Promise.resolve(true))
const session = (over: Partial<Session> = {}): Session => ({
  status: "idle",
  error: null,
  activity: null,
  partial: "",
  micOn: false,
  level: () => 0,
  startVoice: () => Promise.resolve(),
  sendText,
  stop: () => undefined,
  ...over,
})

const saved: CoachMessage[] = [
  {
    id: "1",
    role: "user",
    content: "hello coach",
    spoken: false,
    createdAt: "2026-12-01T10:00:00Z",
  },
  {
    id: "2",
    role: "assistant",
    content: "hello you",
    spoken: false,
    createdAt: "2026-12-01T10:00:05Z",
  },
]

let options: Options
function setup(over: Partial<Session> = {}, messages = saved) {
  vi.mocked(useVoiceSession).mockImplementation((o) => {
    options = o
    return session(over)
  })
  const client = new QueryClient()
  client.setQueryData(coachMessagesQuery("t1").queryKey, messages)
  render(
    <QueryClientProvider client={client}>
      <CoachConversation threadId="t1" />
    </QueryClientProvider>,
  )
  return client
}

beforeEach(() => {
  window.HTMLElement.prototype.scrollIntoView = vi.fn<() => void>()
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe("CoachConversation", () => {
  it("shows saved messages, the user's on the right", () => {
    setup()
    expect(screen.getByText("hello you")).toBeTruthy()
    expect(screen.getByText("hello coach").closest("div")?.className).toContain("ml-auto")
  })

  it("sends typed text through sendText and clears the box", async () => {
    setup()
    const box = screen.getByLabelText("Message")
    fireEvent.change(box, { target: { value: "what now?" } })
    fireEvent.click(screen.getByLabelText("Send"))
    expect(sendText).toHaveBeenCalledWith("what now?")
    await waitFor(() => expect((box as HTMLTextAreaElement).value).toBe(""))
  })

  it("keeps the typed text when it could not be sent", async () => {
    sendText.mockResolvedValueOnce(false)
    setup()
    const box = screen.getByLabelText("Message")
    fireEvent.change(box, { target: { value: "what now?" } })
    fireEvent.click(screen.getByLabelText("Send"))
    await waitFor(() => expect(sendText).toHaveBeenCalled())
    await sendText.mock.results[0]?.value
    await waitFor(() => expect(screen.getByLabelText("Send")).toHaveProperty("disabled", false))
    expect((box as HTMLTextAreaElement).value).toBe("what now?")
  })

  it("ignores a second Enter while the first send is pending", async () => {
    let resolve: (sent: boolean) => void = () => undefined
    sendText.mockReturnValueOnce(new Promise<boolean>((r) => (resolve = r)))
    setup()
    const box = screen.getByLabelText("Message")
    fireEvent.change(box, { target: { value: "hi" } })
    fireEvent.keyDown(box, { key: "Enter" })
    fireEvent.keyDown(box, { key: "Enter" })
    fireEvent.click(screen.getByLabelText("Send"))
    expect(sendText).toHaveBeenCalledTimes(1)
    expect(screen.getByLabelText("Send")).toHaveProperty("disabled", true)
    resolve(true)
    await waitFor(() => expect(screen.getByLabelText("Send")).toHaveProperty("disabled", false))
  })

  it("keeps text typed during the wait when the send succeeds", async () => {
    let resolve: (sent: boolean) => void = () => undefined
    sendText.mockReturnValueOnce(new Promise<boolean>((r) => (resolve = r)))
    setup()
    const box = screen.getByLabelText("Message") as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: "hi" } })
    fireEvent.keyDown(box, { key: "Enter" })
    fireEvent.change(box, { target: { value: "hi, and also" } })
    resolve(true)
    await waitFor(() => expect(screen.getByLabelText("Send")).toHaveProperty("disabled", false))
    expect(box.value).toBe("hi, and also")
  })

  it("shows Connecting… while the session connects", () => {
    setup({ status: "connecting" })
    expect(screen.getByText("Connecting…")).toBeTruthy()
  })

  it("sends on Enter, but not on Shift+Enter or during IME composition", async () => {
    setup()
    const box = screen.getByLabelText("Message")
    fireEvent.change(box, { target: { value: "hi" } })
    fireEvent.keyDown(box, { key: "Enter", shiftKey: true })
    fireEvent.keyDown(box, { key: "Enter", isComposing: true })
    expect(sendText).not.toHaveBeenCalled()
    fireEvent.keyDown(box, { key: "Enter" })
    await waitFor(() => expect(sendText).toHaveBeenCalledWith("hi"))
  })

  it("rolls the message back out of the cache and toasts when saving fails", async () => {
    vi.mocked(addMessage).mockRejectedValueOnce(new Error("offline"))
    const client = setup({}, [])
    options.onTurn({ role: "user", content: "hi", spoken: false, at: "2026-12-02T09:00:00Z" })
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("offline"))
    expect(client.getQueryData(coachMessagesQuery("t1").queryKey)).toEqual([])
  })

  it("saves a turn from onTurn with the thread title from the first user message", async () => {
    const client = setup({}, [])
    options.onTurn({
      role: "user",
      content: "what slipped this week?",
      spoken: false,
      at: "2026-12-02T09:00:00Z",
    })
    await waitFor(() => expect(addMessage).toHaveBeenCalled())
    expect(addMessage).toHaveBeenCalledWith(
      "t1",
      expect.objectContaining({ role: "user", content: "what slipped this week?" }),
      "what slipped this week?",
    )
    expect(client.getQueryData(coachMessagesQuery("t1").queryKey)).toHaveLength(1)
  })

  it("shows the error and a link to Settings when status is error", () => {
    setup({ status: "error", error: "Mic blocked" })
    expect(screen.getByText("Mic blocked")).toBeTruthy()
    expect(screen.getByText("Settings").closest("a")?.getAttribute("href")).toBe("/settings")
  })

  it("turns the mic button into End while the microphone is on", () => {
    setup({ micOn: true, status: "listening" })
    expect(screen.getByLabelText("End voice")).toBeTruthy()
    expect(screen.queryByLabelText("Start voice")).toBeNull()
    expect(screen.getByText("You")).toBeTruthy()
  })

  it("names the assistant while it is speaking", () => {
    setup({ micOn: true, status: "speaking" })
    expect(screen.getByText("Assistant", { selector: "output" })).toBeTruthy()
  })
})
