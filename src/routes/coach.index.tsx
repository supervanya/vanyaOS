import { createFileRoute, redirect } from "@tanstack/react-router"

export const Route = createFileRoute("/coach/")({
  beforeLoad: () => {
    // A new conversation costs no row until its first message.
    throw redirect({
      to: "/coach/$threadId",
      params: { threadId: crypto.randomUUID() },
      replace: true,
    })
  },
})
