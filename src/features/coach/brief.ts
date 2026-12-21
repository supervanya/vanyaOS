// What the assistant knows before the first question: how to behave, plus a
// snapshot of goals, tasks, the project and the retro areas.

import type { QueryClient } from "@tanstack/react-query"
import { configQuery } from "@/features/config/queries"
import { morningQuery } from "@/features/entries/queries"
import { projectsQuery } from "@/features/projects/queries"
import { latestRetroDatesQuery, retroAreasQuery } from "@/features/retro/queries"
import { tasksQuery } from "@/features/tasks/queries"
import { defaultEntryDate, isoFromDate, todayISO } from "@/lib/dates"
import type { Goal } from "@/lib/config"
import type { Project } from "@/features/projects/api"
import type { RetroArea } from "@/features/retro/api"
import type { Task } from "@/features/tasks/api"
import { openTaskLines } from "./tools"

export const COACH_INSTRUCTIONS = `You are the owner's personal assistant. You help them plan their days and weeks, keep on top of their tasks and priorities, and answer questions about their own journal, habits, tasks and retrospectives.
- Look things up with your tools before answering questions about their history; do not guess.
- Say which dates an answer came from.
- You can only read. Never claim to have changed, added or completed anything.
- Tasks carry no due date. Say so when asked about deadlines.
- Keep spoken answers short and offer more detail on request.`

export type BriefData = {
  goals: Goal[]
  tasks: Task[]
  projects: Project[]
  areas: RetroArea[]
  retroDates: Record<string, string> // last coach run per area id
  intention: string // today's morning intention
}

/** Instructions plus the fixed brief, sent as the session's instructions. */
export async function buildBrief(queryClient: QueryClient): Promise<string> {
  const [config, tasks, projects, areas, retroDates, morning] = await Promise.all([
    queryClient.ensureQueryData(configQuery),
    queryClient.ensureQueryData(tasksQuery),
    queryClient.ensureQueryData(projectsQuery),
    queryClient.ensureQueryData(retroAreasQuery),
    queryClient.ensureQueryData(latestRetroDatesQuery),
    queryClient.ensureQueryData(morningQuery(defaultEntryDate())),
  ])
  return formatBrief(
    { goals: config.goals, tasks, projects, areas, retroDates, intention: morning.entry.intention },
    todayISO(),
  )
}

export function formatBrief(data: BriefData, today: string): string {
  const goals = data.goals.map(
    (g) => `- ${g.label}: ${Math.round(g.progress * 100)}%${g.note ? ` (${g.note})` : ""}`,
  )
  const tasks = openTaskLines(data.tasks, today)
  const project = data.projects.find((p) => p.status === "in_progress")
  const areas = data.areas
    .filter((a) => !a.archived)
    .map((a) => {
      const lastRun = data.retroDates[a.id]
      return `- ${a.label}: ${lastRun ? `last run ${isoFromDate(new Date(lastRun))}` : "never run"}`
    })
  const section = (heading: string, lines: string[], empty: string) =>
    `## ${heading}\n${lines.length ? lines.join("\n") : empty}`

  return [
    COACH_INSTRUCTIONS,
    `## Today\n${today}\nMorning intention: ${data.intention.trim() || "(not written yet)"}`,
    section("Goals", goals, "(no goals)"),
    section("Open tasks", tasks, "(no open tasks)"),
    section("Project in progress", project ? [project.name] : [], "(none)"),
    section("Retro areas", areas, "(no retro areas)"),
  ].join("\n\n")
}
