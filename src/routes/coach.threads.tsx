import { useSuspenseQuery } from "@tanstack/react-query"
import { createFileRoute, Link } from "@tanstack/react-router"

import { coachThreadsQuery } from "@/features/coach/queries"
import { PageHeader } from "@/components/PageHeader"

export const Route = createFileRoute("/coach/threads")({
  loader: ({ context: { queryClient } }) => queryClient.ensureQueryData(coachThreadsQuery),
  component: CoachThreads,
})

function CoachThreads() {
  const { data: threads } = useSuspenseQuery(coachThreadsQuery)

  return (
    <>
      <PageHeader back={{ to: "/coach", label: "Assistant" }} label="Conversations" />
      <div className="mt-4 flex flex-col gap-2">
        {threads.length === 0 && (
          <p className="text-[13px] text-muted-foreground">No conversations yet.</p>
        )}
        {threads.map((t) => (
          <Link
            key={t.id}
            to="/coach/$threadId"
            params={{ threadId: t.id }}
            className="flex items-center justify-between gap-3 rounded-lg border border-border bg-input/20 px-4 py-3 text-[14px]"
          >
            <span className="truncate font-medium">{t.title}</span>
            <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
              {new Date(t.updatedAt).toLocaleDateString()}
            </span>
          </Link>
        ))}
      </div>
    </>
  )
}
