import { describe, expect, it } from "vitest"
import { threadTitle } from "./api"

describe("threadTitle", () => {
  it("collapses whitespace", () => {
    expect(threadTitle("  what   slipped\nthis week? ")).toBe("what slipped this week?")
  })

  it("cuts to 60 characters", () => {
    expect(threadTitle("x".repeat(80))).toHaveLength(60)
  })

  it("falls back for blank text", () => {
    expect(threadTitle("   ")).toBe("New conversation")
  })
})
