import { describe, expect, it } from "vitest"
import type { Project } from "@/features/projects/api"
import type { RetroArea } from "@/features/retro/api"
import type { Task } from "@/features/tasks/api"
import { COACH_INSTRUCTIONS, formatBrief, type BriefData } from "./brief"

const task = (text: string, createdAt: string): Task => ({
  id: text,
  scope: "week",
  size: "small",
  text,
  completedAt: null,
  sortOrder: 0,
  createdAt,
})

const area = (id: string, label: string, archived = false): RetroArea => ({
  id,
  key: id,
  label,
  sortOrder: 0,
  archived,
})

const data: BriefData = {
  goals: [
    { id: "g1", label: "Run 10k", progress: 0.4, note: "knee permitting" },
    { id: "g2", label: "Read more", progress: 0 },
  ],
  tasks: [task("call dentist", "2026-11-09T09:00:00Z"), task("done", "2026-11-01T09:00:00Z")],
  projects: [
    { id: "p1", name: "Parked", emoji: null, status: "parking_lot", sortOrder: 0 },
    { id: "p2", name: "VanyaOS", emoji: null, status: "in_progress", sortOrder: 1 },
  ] satisfies Project[],
  areas: [area("health", "Health"), area("old", "Old", true), area("work", "Work")],
  retroDates: { health: "2026-11-20T10:00:00Z" },
  intention: "Protect the morning",
}

describe("formatBrief", () => {
  it("formats the brief sections in order", () => {
    const brief = formatBrief(data, "2026-12-02")
    const order = [
      "## Today",
      "## Goals",
      "## Open tasks",
      "## Project in progress",
      "## Retro areas",
    ]
    const at = order.map((heading) => brief.indexOf(heading))
    expect(at.every((i) => i >= 0)).toBe(true)
    expect(at).toEqual(at.toSorted((a, b) => a - b))
    expect(brief.startsWith(COACH_INSTRUCTIONS)).toBe(true)
  })

  it("fills each section from the data", () => {
    const brief = formatBrief(data, "2026-12-02")
    expect(brief).toContain("2026-12-02")
    expect(brief).toContain("Protect the morning")
    expect(brief).toContain("- Run 10k: 40% (knee permitting)")
    expect(brief).toContain("- Read more: 0%")
    expect(brief).toContain("- call dentist (week, small, 23 days old)")
    expect(brief).toContain("VanyaOS")
    expect(brief).not.toContain("Parked")
    expect(brief).toContain("- Health: last run 2026-11-20")
    expect(brief).toContain("- Work: never run")
    expect(brief).not.toContain("Old")
  })

  it("says so when there are no goals, tasks, project or intention", () => {
    const brief = formatBrief(
      { goals: [], tasks: [], projects: [], areas: [], retroDates: {}, intention: "" },
      "2026-12-02",
    )
    expect(brief).toContain("(no goals)")
    expect(brief).toContain("(no open tasks)")
    expect(brief).toContain("(none)")
    expect(brief).toContain("(not written yet)")
    expect(brief).toContain("(no retro areas)")
  })
})
