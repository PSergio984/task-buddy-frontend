import { renderHook, act } from "@testing-library/react"
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { useTaskFilters } from "./useTaskFilters"
import type { Task } from "@/lib/api"

let mockSidebarFilter = "upcoming"

vi.mock("@/contexts/FilterContext", () => ({
  useFilters: () => ({
    activeSidebarFilter: mockSidebarFilter,
    selectedPriorities: [],
    setSelectedPriorities: vi.fn(),
  }),
}))

function makeTask(id: number, title: string, dueDate: string): Task {
  return {
    id,
    title,
    description: "",
    completed: false,
    priority: "MEDIUM",
    due_date: dueDate,
    project_id: null,
    user_id: 1,
    position: id,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    subtasks: [],
    tags: [],
  } as unknown as Task
}

describe("useTaskFilters midnight rollover", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    mockSidebarFilter = "upcoming"
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it("recomputes upcoming window when the clock crosses midnight", () => {
    vi.setSystemTime(new Date(2026, 11, 10, 23, 59, 30))
    const tasks = [
      makeTask(1, "Yesterday by day 2", "2026-12-10T12:00:00"),
      makeTask(2, "Day 17 task", "2026-12-17T12:00:00"),
    ]

    const { result } = renderHook(() => useTaskFilters(tasks))
    expect(result.current.sortedTasks.map((t) => t.id)).toEqual([1])

    act(() => {
      vi.advanceTimersByTime(65_000)
    })

    expect(result.current.sortedTasks.map((t) => t.id)).toEqual([2])
  })

  it("recomputes upcoming window on visibilitychange when returning to visible after midnight", () => {
    vi.setSystemTime(new Date(2026, 11, 10, 23, 59, 0))
    const tasks = [
      makeTask(1, "Dec 10 task", "2026-12-10T12:00:00"),
      makeTask(2, "Dec 17 task", "2026-12-17T12:00:00"),
    ]

    const { result } = renderHook(() => useTaskFilters(tasks))
    expect(result.current.sortedTasks.map((t) => t.id)).toEqual([1])

    // Advance system clock past midnight without firing the 60s interval
    vi.setSystemTime(new Date(2026, 11, 11, 8, 0, 0))
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    })

    act(() => {
      document.dispatchEvent(new Event("visibilitychange"))
    })

    expect(result.current.sortedTasks.map((t) => t.id)).toEqual([2])
  })
})
