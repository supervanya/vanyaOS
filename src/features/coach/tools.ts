// The read-only lookups the voice coach can call. They run in the browser
// through the signed-in Supabase client; a failure comes back as text for the
// model, never as a throw.

import { loadConfig } from "@/features/config/api"
import { listRetroAreas } from "@/features/retro/api"
import { buildSignal } from "@/features/retro/intake"
import { listTasks, type Task } from "@/features/tasks/api"
import { loadTrendSeries } from "@/features/trends/api"
import { bucketize, type Point } from "@/features/trends/math"
import { isoFromDate, shiftISO, todayISO } from "@/lib/dates"
import { errorMessage } from "@/lib/errors"
import { isOneOf, isRecord } from "@/lib/parse"
import { supabase } from "@/lib/supabaseClient"

export type CoachTool = {
  type: "function"
  name: string
  description: string
  parameters: Record<string, unknown>
}

const MAX_DAYS = 45
const MAX_SEARCH_RESULTS = 20
const SNIPPET_LENGTH = 240
const DEFAULT_COMPLETED_DAYS = 30
const MAX_COMPLETED_TASKS = 100
const MAX_WEEKLY_BUCKETS = 26
const WEEK = 7
const MONTH = 30
const TASK_STATUSES = ["open", "completed"] as const

const dateParam = (description: string) => ({
  type: "string",
  description: `${description} (YYYY-MM-DD)`,
})

const schema = (properties: Record<string, unknown>, required: string[]) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
})

export const COACH_TOOLS: CoachTool[] = [
  {
    type: "function",
    name: "get_days",
    description: `The journal for a date range: metric averages and trends, habit tallies, morning intentions and written reflections. At most ${MAX_DAYS} days; a longer range returns the most recent ${MAX_DAYS}.`,
    parameters: schema({ from: dateParam("First day"), to: dateParam("Last day") }, ["from", "to"]),
  },
  {
    type: "function",
    name: "search_journal",
    description: `Finds days whose reflection or morning intention matches a word or phrase (English full-text search). Returns up to ${MAX_SEARCH_RESULTS} days, newest first, with a snippet.`,
    parameters: schema({ query: { type: "string", description: "Words to look for" } }, ["query"]),
  },
  {
    type: "function",
    name: "get_tasks",
    description:
      "Tasks: every open task with its scope, size and age, or the tasks completed since a date. Tasks have no due date.",
    parameters: schema(
      {
        status: { type: "string", enum: TASK_STATUSES },
        since: dateParam(
          `For completed tasks only: earliest completion day, default ${DEFAULT_COMPLETED_DAYS} days ago`,
        ),
      },
      ["status"],
    ),
  },
  {
    type: "function",
    name: "get_retro",
    description:
      "A life-area retrospective document: the newest version, or the newest on or before a date, plus the dates of all versions.",
    parameters: schema(
      {
        area: { type: "string", description: "The area's key or name" },
        version: dateParam("Return the version current on this day instead of the newest"),
      },
      ["area"],
    ),
  },
  {
    type: "function",
    name: "get_trends",
    description: `Metric averages and habit completion rates per bucket over a date range: weekly buckets up to ${MAX_WEEKLY_BUCKETS} weeks, monthly beyond.`,
    parameters: schema({ from: dateParam("First day"), to: dateParam("Last day") }, ["from", "to"]),
  },
]

type Args = Record<string, unknown>

const LOOKUPS = new Map<string, (args: Args, today: string) => Promise<string>>([
  ["get_days", getDays],
  ["search_journal", searchJournal],
  ["get_tasks", getTasks],
  ["get_retro", getRetro],
  ["get_trends", getTrends],
])

/** Runs one lookup. Never throws: failures come back as text starting "Error: ". */
export async function runCoachTool(name: string, argsJson: string): Promise<string> {
  const lookup = LOOKUPS.get(name)
  if (!lookup) return `Error: unknown tool "${name}"`
  try {
    const args: unknown = JSON.parse(argsJson)
    if (!isRecord(args)) throw new Error("arguments must be a JSON object")
    return await lookup(args, todayISO())
  } catch (err) {
    return `Error: ${errorMessage(err)}`
  }
}

/** One short line for the UI while a lookup runs. */
export function describeToolCall(name: string, argsJson: string): string {
  let args: unknown
  try {
    args = JSON.parse(argsJson)
  } catch {
    args = {}
  }
  const arg = (key: string) => (isRecord(args) && typeof args[key] === "string" ? args[key] : "?")
  switch (name) {
    case "get_days":
      return `reading days, ${arg("from")} to ${arg("to")}`
    case "search_journal":
      return `searching the journal for "${arg("query")}"`
    case "get_tasks":
      return `looking at ${arg("status")} tasks`
    case "get_retro":
      return `reading the ${arg("area")} retro`
    case "get_trends":
      return `checking trends, ${arg("from")} to ${arg("to")}`
    default:
      return `running ${name}`
  }
}

// --- Arguments ---------------------------------------------------------------

function textArg(args: Args, key: string): string {
  const value = args[key]
  if (typeof value === "string" && value.trim()) return value.trim()
  throw new Error(`"${key}" must be a non-empty string`)
}

function dateArg(args: Args, key: string): string {
  const value = textArg(args, key)
  if (/^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value))) return value
  throw new Error(`"${key}" must be a YYYY-MM-DD date`)
}

function rangeArgs(args: Args): { from: string; to: string } {
  const from = dateArg(args, "from")
  const to = dateArg(args, "to")
  if (from > to) throw new Error('"from" must not be after "to"')
  return { from, to }
}

/** Open tasks, oldest first, one line each with scope, size and age. */
export function openTaskLines(tasks: Task[], today: string): string[] {
  return tasks
    .filter((t) => !t.completedAt)
    .toSorted((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map((t) => {
      const age = daysBetween(localDay(t.createdAt), today)
      return `- ${t.text} (${t.scope}, ${t.size}, ${age} days old)`
    })
}

// The local calendar day of a timestamp, to compare with the local "today".
const localDay = (timestamp: string) => isoFromDate(new Date(timestamp))

const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000)

// --- Lookups -----------------------------------------------------------------

async function getDays(args: Args): Promise<string> {
  const { from, to } = rangeArgs(args)
  const earliest = shiftISO(to, 1 - MAX_DAYS)
  const start = from < earliest ? earliest : from
  const signal = await buildSignal(`${start} to ${to}`, start, to)
  return start === from
    ? signal
    : `${signal}\n\n(range cut to ${MAX_DAYS} days from ${start}; ask again for earlier dates)`
}

async function searchJournal(args: Args): Promise<string> {
  const query = textArg(args, "query")
  // Quoted so commas and parentheses in the words don't end the filter early.
  const term = `"${query.replace(/[\\"]/g, "\\$&")}"`
  const { data, error } = await supabase
    .from("entries")
    .select("entry_date, reflection, intention")
    .or(`reflection.wfts(english).${term},intention.wfts(english).${term}`)
    .order("entry_date", { ascending: false })
    .limit(MAX_SEARCH_RESULTS)
  if (error) throw error
  if (!data.length) return "(no matches)"
  const words = query.toLowerCase().split(/\W+/).filter(Boolean)
  return data
    .map((row) => {
      const fields = [row.reflection ?? "", row.intention]
        .map((text) => text.replace(/\s+/g, " ").trim())
        .filter(Boolean)
      const hit = fields.find((text) => words.some((w) => text.toLowerCase().includes(w)))
      return `- ${row.entry_date}: ${(hit ?? fields[0] ?? "").slice(0, SNIPPET_LENGTH)}`
    })
    .join("\n")
}

async function getTasks(args: Args, today: string): Promise<string> {
  const status = textArg(args, "status")
  if (!isOneOf(TASK_STATUSES, status)) throw new Error('"status" must be "open" or "completed"')
  if (status === "open") {
    const lines = openTaskLines(await listTasks(), today)
    return lines.length ? lines.join("\n") : "(no open tasks)"
  }
  const since =
    args.since === undefined ? shiftISO(today, -DEFAULT_COMPLETED_DAYS) : dateArg(args, "since")
  const { data, error } = await supabase
    .from("tasks")
    .select("text, completed_at")
    .eq("archived", false)
    .gte("completed_at", since)
    .order("completed_at", { ascending: false })
    .limit(MAX_COMPLETED_TASKS)
  if (error) throw error
  if (!data.length) return `(no tasks completed since ${since})`
  const lines = data.flatMap((t) =>
    t.completed_at ? [`- ${localDay(t.completed_at)}: ${t.text}`] : [],
  )
  if (data.length === MAX_COMPLETED_TASKS) {
    lines.push(
      `(cut to the ${MAX_COMPLETED_TASKS} most recently completed; ask with a later "since" for the rest)`,
    )
  }
  return lines.join("\n")
}

async function getRetro(args: Args): Promise<string> {
  const name = textArg(args, "area")
  const version = args.version === undefined ? null : dateArg(args, "version")
  const areas = await listRetroAreas()
  const wanted = name.toLowerCase()
  const area = areas.find((a) => a.key.toLowerCase() === wanted || a.label.toLowerCase() === wanted)
  if (!area) {
    throw new Error(`no area "${name}". Areas: ${areas.map((a) => a.label).join(", ")}`)
  }
  const { data, error } = await supabase
    .from("retros")
    .select("doc_md, created_at")
    .eq("area_id", area.id)
    .order("created_at", { ascending: false })
  if (error) throw error
  if (!data.length) return `(no retro written yet for ${area.label})`
  const dates = data.map((v) => localDay(v.created_at))
  const index = version === null ? 0 : dates.findIndex((d) => d <= version)
  const doc = data[index]
  if (!doc) {
    throw new Error(`no version on or before ${version}. Versions: ${dates.join(", ")}`)
  }
  return `Retro: ${area.label}, version ${dates[index]}\n\n${doc.doc_md}\n\nVersions: ${dates.join(", ")}`
}

async function getTrends(args: Args): Promise<string> {
  const { from, to } = rangeArgs(args)
  const days = daysBetween(from, to) + 1
  const weekly = Math.ceil(days / WEEK) <= MAX_WEEKLY_BUCKETS
  const size = weekly ? WEEK : MONTH
  const config = await loadConfig()
  const series = await loadTrendSeries(config)

  const line = (label: string, points: Point[] | undefined, show: (mean: number) => string) => {
    const buckets = bucketize(points ?? [], from, to, size).flatMap((b) =>
      b.mean === null ? [] : [`${b.start} ${show(b.mean)}`],
    )
    return buckets.length ? [`- ${label}: ${buckets.join("; ")}`] : []
  }
  const metrics = config.metrics.flatMap((m) =>
    line(`${m.label} (0-${m.scale})`, series.metrics[m.id], (mean) => mean.toFixed(1)),
  )
  const habits = config.habits.flatMap((h) =>
    line(h.label, series.habits[h.id], (mean) => `${Math.round(mean * 100)}%`),
  )
  return [
    `Trends ${from} to ${to}, ${weekly ? "weekly" : "monthly"} buckets (${size} days, each labelled by its first day).`,
    "",
    "Metrics (average):",
    ...(metrics.length ? metrics : ["(none logged)"]),
    "",
    "Habits (completion rate):",
    ...(habits.length ? habits : ["(none logged)"]),
  ].join("\n")
}
