import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { loadConfig } from "@/features/config/api"
import { listRetroAreas } from "@/features/retro/api"
import { buildSignal } from "@/features/retro/intake"
import { listTasks, type Task } from "@/features/tasks/api"
import { loadTrendSeries } from "@/features/trends/api"
import { COACH_TOOLS, describeToolCall, runCoachTool } from "./tools"

// Every awaited query resolves to `result.value`; every chained call is recorded.
const db = vi.hoisted(() => ({
  result: { data: [] as unknown, error: null },
  calls: [] as [string, unknown[]][],
}))
vi.mock("@/lib/supabaseClient", () => {
  const builder: object = new Proxy(
    {},
    {
      get: (_, method: string) =>
        method === "then"
          ? (resolve: (value: unknown) => void) => resolve(db.result)
          : (...args: unknown[]) => {
              db.calls.push([method, args])
              return builder
            },
    },
  )
  return { supabase: { from: () => builder } }
})
vi.mock("@/features/retro/intake", () => ({ buildSignal: vi.fn<typeof buildSignal>() }))
vi.mock("@/features/tasks/api", () => ({ listTasks: vi.fn<typeof listTasks>() }))
vi.mock("@/features/retro/api", () => ({ listRetroAreas: vi.fn<typeof listRetroAreas>() }))
vi.mock("@/features/config/api", () => ({ loadConfig: vi.fn<typeof loadConfig>() }))
vi.mock("@/features/trends/api", () => ({ loadTrendSeries: vi.fn<typeof loadTrendSeries>() }))

const task = (text: string, createdAt: string, overrides: Partial<Task> = {}): Task => ({
  id: text,
  scope: "week",
  size: "medium",
  text,
  completedAt: null,
  sortOrder: 0,
  createdAt,
  ...overrides,
})

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date("2026-12-02T12:00:00"))
  db.result = { data: [], error: null }
  db.calls.length = 0
})
afterEach(() => vi.useRealTimers())

describe("runCoachTool", () => {
  it("returns an error string for an unknown tool", async () => {
    expect(await runCoachTool("drop_tables", "{}")).toBe('Error: unknown tool "drop_tables"')
  })

  it("returns an error string for arguments that are not JSON", async () => {
    expect(await runCoachTool("get_days", "{from:")).toMatch(/^Error: /)
  })

  it("returns an error string for a missing or malformed argument", async () => {
    expect(await runCoachTool("get_days", '{"from":"yesterday","to":"2026-12-02"}')).toBe(
      'Error: "from" must be a YYYY-MM-DD date',
    )
    expect(await runCoachTool("search_journal", "{}")).toBe(
      'Error: "query" must be a non-empty string',
    )
  })

  it("returns an error string when a lookup throws", async () => {
    vi.mocked(listTasks).mockRejectedValue(new Error("offline"))
    expect(await runCoachTool("get_tasks", '{"status":"open"}')).toBe("Error: offline")
  })
})

describe("get_days", () => {
  it("passes a short range straight through", async () => {
    vi.mocked(buildSignal).mockResolvedValue("signal")
    expect(await runCoachTool("get_days", '{"from":"2026-11-01","to":"2026-11-30"}')).toBe("signal")
    expect(buildSignal).toHaveBeenCalledWith("2026-11-01 to 2026-11-30", "2026-11-01", "2026-11-30")
  })

  it("cuts a long range to the most recent 45 days and says so", async () => {
    vi.mocked(buildSignal).mockResolvedValue("signal")
    const out = await runCoachTool("get_days", '{"from":"2025-01-01","to":"2026-12-02"}')
    expect(buildSignal).toHaveBeenCalledWith("2026-10-19 to 2026-12-02", "2026-10-19", "2026-12-02")
    expect(out).toContain("(range cut to 45 days from 2026-10-19; ask again for earlier dates)")
  })
})

describe("search_journal", () => {
  it("searches both columns with English full-text and lists snippets newest first", async () => {
    db.result = {
      data: [
        { entry_date: "2026-11-20", reflection: "Slept   badly\nagain", intention: "rest" },
        { entry_date: "2026-11-02", reflection: "", intention: "Protect my sleep" },
      ],
      error: null,
    }
    const out = await runCoachTool("search_journal", '{"query":"sleep, \\"badly\\""}')
    expect(out).toBe("- 2026-11-20: Slept badly again\n- 2026-11-02: Protect my sleep")
    expect(db.calls).toContainEqual([
      "or",
      [
        'reflection.wfts(english)."sleep, \\"badly\\"",intention.wfts(english)."sleep, \\"badly\\""',
      ],
    ])
    expect(db.calls).toContainEqual(["limit", [20]])
  })

  it("cuts a snippet to 240 characters", async () => {
    db.result = {
      data: [{ entry_date: "2026-11-20", reflection: "x".repeat(500), intention: "" }],
      error: null,
    }
    const out = await runCoachTool("search_journal", '{"query":"x"}')
    expect(out).toBe(`- 2026-11-20: ${"x".repeat(240)}`)
  })

  it("says so when nothing matches", async () => {
    expect(await runCoachTool("search_journal", '{"query":"zebra"}')).toBe("(no matches)")
  })
})

describe("get_tasks", () => {
  it("lists open tasks oldest first with their age", async () => {
    vi.mocked(listTasks).mockResolvedValue([
      task("new one", "2026-11-30T09:00:00Z", { scope: "today", size: "small" }),
      task("old one", "2026-11-09T09:00:00Z", { size: "big" }),
      task("done one", "2026-11-01T09:00:00Z", { completedAt: "2026-11-28T09:00:00Z" }),
    ])
    expect(await runCoachTool("get_tasks", '{"status":"open"}')).toBe(
      "- old one (week, big, 23 days old)\n- new one (today, small, 2 days old)",
    )
  })

  it("lists tasks completed since a date, defaulting to 30 days ago", async () => {
    db.result = {
      data: [{ text: "shipped it", completed_at: "2026-11-28T09:00:00Z" }],
      error: null,
    }
    expect(await runCoachTool("get_tasks", '{"status":"completed"}')).toBe(
      "- 2026-11-28: shipped it",
    )
    expect(db.calls).toContainEqual(["gte", ["completed_at", "2026-11-02"]])
    await runCoachTool("get_tasks", '{"status":"completed","since":"2026-10-01"}')
    expect(db.calls).toContainEqual(["gte", ["completed_at", "2026-10-01"]])
  })

  it("dates tasks by the local day, so age is never negative", async () => {
    // Local 00:30 is the previous UTC day east of UTC; local 23:30 is the next one west of it.
    vi.mocked(listTasks).mockResolvedValue([
      task("early", new Date(2026, 11, 2, 0, 30).toISOString()),
      task("late", new Date(2026, 11, 2, 23, 30).toISOString()),
    ])
    expect(await runCoachTool("get_tasks", '{"status":"open"}')).toBe(
      "- early (week, medium, 0 days old)\n- late (week, medium, 0 days old)",
    )
  })

  it("cuts completed tasks to the 100 most recent and says so", async () => {
    db.result = {
      data: Array.from({ length: 100 }, (_, i) => ({
        text: `t${i}`,
        completed_at: "2026-11-28T09:00:00Z",
      })),
      error: null,
    }
    const out = await runCoachTool("get_tasks", '{"status":"completed"}')
    expect(db.calls).toContainEqual(["limit", [100]])
    expect(out.split("\n")).toHaveLength(101)
    expect(out.endsWith('ask with a later "since" for the rest)')).toBe(true)
  })

  it("rejects an unknown status", async () => {
    expect(await runCoachTool("get_tasks", '{"status":"later"}')).toMatch(/^Error: "status"/)
  })
})

describe("get_retro", () => {
  const areas = [
    { id: "a1", key: "health", label: "Health", sortOrder: 0, archived: false },
    { id: "a2", key: "work", label: "Deep Work", sortOrder: 1, archived: false },
  ]
  const versions = [
    { doc_md: "newest doc", created_at: "2026-11-20T10:00:00Z" },
    { doc_md: "middle doc", created_at: "2026-10-15T10:00:00Z" },
    { doc_md: "first doc", created_at: "2026-09-01T10:00:00Z" },
  ]
  beforeEach(() => {
    vi.mocked(listRetroAreas).mockResolvedValue(areas)
    db.result = { data: versions, error: null }
  })

  it("returns the newest doc and the version dates, matching the label case-insensitively", async () => {
    expect(await runCoachTool("get_retro", '{"area":"deep WORK"}')).toBe(
      "Retro: Deep Work, version 2026-11-20\n\nnewest doc\n\nVersions: 2026-11-20, 2026-10-15, 2026-09-01",
    )
  })

  it("returns the newest version on or before the given date", async () => {
    const out = await runCoachTool("get_retro", '{"area":"health","version":"2026-10-15"}')
    expect(out).toContain("version 2026-10-15\n\nmiddle doc")
  })

  it("errors when no version is that old", async () => {
    const out = await runCoachTool("get_retro", '{"area":"health","version":"2026-01-01"}')
    expect(out).toBe(
      "Error: no version on or before 2026-01-01. Versions: 2026-11-20, 2026-10-15, 2026-09-01",
    )
  })

  it("lists the areas for an unknown one", async () => {
    expect(await runCoachTool("get_retro", '{"area":"money"}')).toBe(
      'Error: no area "money". Areas: Health, Deep Work',
    )
  })

  it("says so when the area has no doc yet", async () => {
    db.result = { data: [], error: null }
    expect(await runCoachTool("get_retro", '{"area":"health"}')).toBe(
      "(no retro written yet for Health)",
    )
  })
})

describe("get_trends", () => {
  beforeEach(() => {
    vi.mocked(loadConfig).mockResolvedValue({
      metrics: [
        {
          id: "mood",
          label: "Mood",
          group: "G",
          higherIsBetter: true,
          scale: 5,
          timing: "evening",
        },
      ],
      habits: [{ id: "walk", label: "Walk" }],
      goals: [],
      activeTheme: "recovery",
      themes: [],
      metricRowId: {},
      habitRowId: {},
    })
    vi.mocked(loadTrendSeries).mockResolvedValue({
      firstDate: "2026-11-01",
      metrics: {
        mood: [
          { date: "2026-11-20", value: 2 },
          { date: "2026-11-21", value: 4 },
          { date: "2026-11-28", value: 5 },
        ],
      },
      habits: {
        walk: [
          { date: "2026-11-20", value: 1 },
          { date: "2026-11-21", value: 0 },
          { date: "2026-11-28", value: 1 },
        ],
      },
      intentionDates: [],
      writtenEveningDates: [],
    })
  })

  it("averages per weekly bucket, with habits as completion rates", async () => {
    const out = await runCoachTool("get_trends", '{"from":"2026-11-19","to":"2026-12-02"}')
    expect(out).toBe(
      [
        "Trends 2026-11-19 to 2026-12-02, weekly buckets (7 days, each labelled by its first day).",
        "",
        "Metrics (average):",
        "- Mood (0-5): 2026-11-19 3.0; 2026-11-26 5.0",
        "",
        "Habits (completion rate):",
        "- Walk: 2026-11-19 50%; 2026-11-26 100%",
      ].join("\n"),
    )
  })

  it("switches to monthly buckets beyond 26 weeks", async () => {
    const out = await runCoachTool("get_trends", '{"from":"2026-01-01","to":"2026-12-02"}')
    expect(out).toContain("monthly buckets (30 days")
  })
})

describe("COACH_TOOLS", () => {
  it("has exactly the five lookups, each with a JSON Schema and its required arguments", () => {
    expect(COACH_TOOLS.map((t) => [t.name, t.parameters.required])).toEqual([
      ["get_days", ["from", "to"]],
      ["search_journal", ["query"]],
      ["get_tasks", ["status"]],
      ["get_retro", ["area"]],
      ["get_trends", ["from", "to"]],
    ])
    for (const tool of COACH_TOOLS) {
      expect(tool.type).toBe("function")
      expect(tool.parameters.type).toBe("object")
    }
  })
})

describe("describeToolCall", () => {
  it("describes each lookup in a short line", () => {
    expect(describeToolCall("get_days", '{"from":"2026-11-01","to":"2026-11-30"}')).toBe(
      "reading days, 2026-11-01 to 2026-11-30",
    )
    expect(describeToolCall("search_journal", '{"query":"sleep"}')).toBe(
      'searching the journal for "sleep"',
    )
    expect(describeToolCall("get_tasks", '{"status":"open"}')).toBe("looking at open tasks")
  })

  it("never throws on bad arguments", () => {
    expect(describeToolCall("get_days", "{from:")).toBe("reading days, ? to ?")
    expect(describeToolCall("nope", "{}")).toBe("running nope")
  })
})
