import { describe, it, expect, beforeEach, vi } from "vitest"
import {
  enqueueMutation,
  listMutations,
  removeMutations,
  pendingMutationCount,
} from "./sync-queue"

const storage = new Map<string, string>()

vi.mock("idb-keyval", () => ({
  get: async (key: string) => {
    await new Promise((r) => setTimeout(r, 5))
    const raw = storage.get(key)
    return raw ? JSON.parse(raw) : undefined
  },
  set: async (key: string, value: unknown) => {
    await new Promise((r) => setTimeout(r, 5))
    storage.set(key, JSON.stringify(value))
  },
  del: async (key: string) => {
    storage.delete(key)
  },
}))

const base = {
  entity: "task" as const,
  id: 5,
  op: "update" as const,
  payload: { title: "Write handoff" },
  client_updated_at: "2026-08-14T10:00:00Z",
}

const USER = 42

describe("sync-queue", () => {
  beforeEach(() => {
    storage.clear()
  })

  it("enqueues a mutation and lists it in insertion order", async () => {
    await enqueueMutation(USER, {
      ...base,
      id: 1,
      client_updated_at: "2026-08-14T10:00:00Z",
    })
    await enqueueMutation(USER, {
      ...base,
      id: 2,
      client_updated_at: "2026-08-14T10:00:01Z",
    })

    const all = await listMutations(USER)
    expect(all).toHaveLength(2)
    expect(all[0].id).toBe(1)
    expect(all[1].id).toBe(2)
    expect(all[0]).toHaveProperty("queueId")
  })

  it("removes only the named mutations", async () => {
    await enqueueMutation(USER, { ...base, id: 1 })
    await enqueueMutation(USER, { ...base, id: 2 })
    const all = await listMutations(USER)

    await removeMutations(USER, [all[0].queueId])
    const remaining = await listMutations(USER)
    expect(remaining).toHaveLength(1)
    expect(remaining[0].id).toBe(2)
  })

  it("clears the whole queue", async () => {
    await enqueueMutation(USER, { ...base, id: 1 })
    await enqueueMutation(USER, { ...base, id: 2 })

    await removeMutations(
      USER,
      (await listMutations(USER)).map((m) => m.queueId)
    )
    expect(await listMutations(USER)).toHaveLength(0)
  })

  it("counts pending mutations", async () => {
    expect(await pendingMutationCount(USER)).toBe(0)
    await enqueueMutation(USER, { ...base, id: 1 })
    await enqueueMutation(USER, { ...base, id: 2 })
    expect(await pendingMutationCount(USER)).toBe(2)
  })

  it("survives a reload by persisting to storage", async () => {
    await enqueueMutation(USER, { ...base, id: 7 })
    const reloaded = await listMutations(USER)
    expect(reloaded).toHaveLength(1)
    expect(reloaded[0].id).toBe(7)
  })

  it("keeps queues of different users isolated", async () => {
    await enqueueMutation(USER, { ...base, id: 1 })
    await enqueueMutation(99, { ...base, id: 2 })

    expect(await pendingMutationCount(USER)).toBe(1)
    expect(await pendingMutationCount(99)).toBe(1)
    expect((await listMutations(USER))[0].id).toBe(1)
    expect((await listMutations(99))[0].id).toBe(2)
  })

  it("serializes concurrent enqueueMutation calls without dropping items", async () => {
    await Promise.all([
      enqueueMutation(USER, { ...base, id: 101 }),
      enqueueMutation(USER, { ...base, id: 102 }),
      enqueueMutation(USER, { ...base, id: 103 }),
    ])

    const all = await listMutations(USER)
    expect(all.map((m) => m.id)).toEqual([101, 102, 103])
  })

  it("serializes concurrent enqueue and remove operations", async () => {
    await enqueueMutation(USER, { ...base, id: 1 })
    const initial = await listMutations(USER)

    await Promise.all([
      removeMutations(USER, [initial[0].queueId]),
      enqueueMutation(USER, { ...base, id: 2 }),
    ])

    const remaining = await listMutations(USER)
    expect(remaining.map((m) => m.id)).toEqual([2])
  })

  it("acquires navigator.locks when available to guard cross-tab writes", async () => {
    const requestMock = vi.fn(
      async (_name: string, callback: () => Promise<unknown>) => callback()
    )
    const originalLocks = navigator.locks
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: { request: requestMock },
    })

    try {
      await enqueueMutation(USER, { ...base, id: 55 })
      expect(requestMock).toHaveBeenCalledWith(
        "task-buddy-sync-queue",
        expect.any(Function)
      )
      expect((await listMutations(USER)).map((m) => m.id)).toEqual([55])
    } finally {
      Object.defineProperty(navigator, "locks", {
        configurable: true,
        value: originalLocks,
      })
    }
  })
})
