import { queryOptions } from "@tanstack/react-query"
import { listMessages, listThreads } from "./api"

export const coachThreadsQuery = queryOptions({
  queryKey: ["coach", "threads"],
  queryFn: listThreads,
})

export const coachMessagesQuery = (threadId: string) =>
  queryOptions({
    queryKey: ["coach", "messages", threadId],
    queryFn: () => listMessages(threadId),
  })
