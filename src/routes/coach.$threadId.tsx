import { createFileRoute } from "@tanstack/react-router"

import { CoachConversation } from "@/features/coach/CoachConversation"
import { coachMessagesQuery } from "@/features/coach/queries"

export const Route = createFileRoute("/coach/$threadId")({
  loader: ({ context: { queryClient }, params: { threadId } }) =>
    queryClient.ensureQueryData(coachMessagesQuery(threadId)),
  component: CoachRoute,
})

function CoachRoute() {
  const { threadId } = Route.useParams()
  return <CoachConversation key={threadId} threadId={threadId} />
}
