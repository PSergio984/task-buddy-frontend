import { renderHook, act } from "@testing-library/react"
import { describe, it, expect, vi, beforeEach } from "vitest"
import type { ReactNode } from "react"

import { SyncProvider, useSync } from "./SyncContext"
import type { FlushResult } from "@/lib/sync-flush"

const auth = vi.hoisted(() => ({ user: { id: 1 } as { id: number } | null }))

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ user: auth.user, loading: false }),
}))

const mockToast = vi.fn()

vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: mockToast }),
}))

vi.mock("@/lib/sync-queue", () => ({
  enqueueMutation: vi.fn(),
  pendingMutationCount: vi.fn(),
}))

vi.mock("@/lib/sync-flush", () => ({
  flushSync: vi.fn(),
}))

vi.mock("@/lib/query-client", () => ({
  queryClient: {
    invalidateQueries: vi.fn(),
    setQueryData: vi.fn(),
    getQueriesData: vi.fn(() => []),
  },
}))

vi.mock("@/lib/api", () => ({
  api: { post: vi.fn() },
}))

import { api } from "@/lib/api"
import { queryClient } from "@/lib/query-client"
import { pendingMutationCount } from "@/lib/sync-queue"
import { flushSync } from "@/lib/sync-flush"

const EMPTY_RESULT: FlushResult = {
  conflicts: [],
  notFound: [],
  delta: { tasks: [], subtasks: [], projects: [] },
  conflictCount: 0,
  retryAfterSec: null,
  since: "s1",
}

describe("SyncProvider triggerFlush", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    auth.user = { id: 1 }
    vi.mocked(pendingMutationCount).mockResolvedValue(0)
    vi.mocked(flushSync).mockResolvedValue(EMPTY_RESULT)
  })

  function renderWithProvider() {
    return renderHook(() => useSync(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <SyncProvider>{children}</SyncProvider>
      ),
    })
  }

  it("drops nothing: a trigger during an in-flight flush runs a trailing flush", async () => {
    let resolveFirst!: (value: FlushResult) => void
    vi.mocked(flushSync)
      .mockImplementationOnce(
        () =>
          new Promise<FlushResult>((resolve) => {
            resolveFirst = resolve
          })
      )
      .mockResolvedValueOnce(EMPTY_RESULT)
    // Call order: userId effect, mount flush, refreshPendingCount, trailing
    // triggerFlush, final refreshPendingCount. Queue stays non-empty until the
    // trailing flush's own count check has consumed a value.
    let countCalls = 0
    vi.mocked(pendingMutationCount).mockImplementation(async () => {
      countCalls += 1
      return countCalls <= 4 ? 1 : 0
    })

    const { result } = renderWithProvider()

    await act(async () => {
      // Let the mount flush start (it holds the deferred flushSync).
      await new Promise((r) => setTimeout(r, 0))
      void result.current.triggerFlush()
      await new Promise((r) => setTimeout(r, 0))
      // Second trigger lands while flush #1 is in flight.
      await result.current.triggerFlush()
      resolveFirst(EMPTY_RESULT)
    })

    await vi.waitFor(() => {
      expect(flushSync).toHaveBeenCalledTimes(2)
    })
    await vi.waitFor(() => {
      expect(result.current.pendingCount).toBe(0)
    })
  })

  it("skips flushing when the queue is empty", async () => {
    vi.mocked(pendingMutationCount).mockResolvedValue(0)
    const { result } = renderWithProvider()

    await act(async () => {
      await result.current.triggerFlush()
    })

    expect(flushSync).not.toHaveBeenCalled()
  })

  it("continues flushing remaining batches when retryAfterSec is null and mutations remain (>500 items)", async () => {
    let remaining = 600
    vi.mocked(pendingMutationCount).mockImplementation(async () => remaining)
    vi.mocked(flushSync).mockImplementation(async () => {
      remaining = Math.max(0, remaining - 500)
      return EMPTY_RESULT
    })

    renderWithProvider()

    await vi.waitFor(() => {
      expect(flushSync).toHaveBeenCalledTimes(2)
    })
    expect(remaining).toBe(0)
  })

  it("does not loop when flushSync rejects with an error while mutations remain", async () => {
    vi.mocked(pendingMutationCount).mockResolvedValue(5)
    vi.mocked(flushSync).mockRejectedValue(new Error("500 internal error"))

    renderWithProvider()

    await vi.waitFor(() => {
      expect(flushSync).toHaveBeenCalledTimes(1)
    })
    await new Promise((r) => setTimeout(r, 20))
    expect(flushSync).toHaveBeenCalledTimes(1)
  })

  describe("when the account changes mid-flush", () => {
    /** User 1 has a flush in flight; user 2 is signed in before it settles. */
    async function switchAccountMidFlush(user2Pending: number) {
      let settleUser1!: (value: FlushResult) => void
      vi.mocked(pendingMutationCount).mockImplementation(async (userId) =>
        userId === 1 ? 3 : user2Pending
      )
      vi.mocked(flushSync).mockImplementationOnce(
        () =>
          new Promise<FlushResult>((resolve) => {
            settleUser1 = resolve
          })
      )
      const view = renderWithProvider()
      await vi.waitFor(() => expect(flushSync).toHaveBeenCalledTimes(1))
      const user1 = view.result.current

      auth.user = { id: 2 }
      await act(async () => {
        view.rerender()
        await new Promise((r) => setTimeout(r, 0))
      })
      return { ...view, user1, settleUser1 }
    }

    it("discards the previous account's result", async () => {
      const { result, settleUser1 } = await switchAccountMidFlush(0)

      await act(async () => {
        settleUser1({
          ...EMPTY_RESULT,
          conflictCount: 1,
          notFound: [{ entity: "task", id: 7, op: "update" }],
        })
        await new Promise((r) => setTimeout(r, 0))
      })

      expect(mockToast).not.toHaveBeenCalled()
      expect(queryClient.getQueriesData).not.toHaveBeenCalled()
      expect(result.current.conflictCount).toBe(0)
      expect(result.current.pendingCount).toBe(0)
    })

    it("runs the trailing flush as the new account with a fresh cursor", async () => {
      const { settleUser1 } = await switchAccountMidFlush(2)

      await act(async () => {
        settleUser1({ ...EMPTY_RESULT, since: "user-1-cursor" })
        await new Promise((r) => setTimeout(r, 0))
      })

      await vi.waitFor(() => expect(flushSync).toHaveBeenCalledTimes(2))
      expect(vi.mocked(flushSync).mock.calls[1][0]).toMatchObject({
        userId: 2,
        since: null,
      })
    })

    it("never sends the previous account's queue on the new session", async () => {
      const { user1, settleUser1 } = await switchAccountMidFlush(0)
      const { sendSync } = vi.mocked(flushSync).mock.calls[0][0]

      await expect(sendSync({ changes: [] })).rejects.toThrow()
      expect(api.post).not.toHaveBeenCalled()

      await act(async () => {
        settleUser1(EMPTY_RESULT)
        await new Promise((r) => setTimeout(r, 0))
        // A caller still holding user 1's callback (e.g. a slow mutation).
        await user1.triggerFlush()
      })
      expect(flushSync).toHaveBeenCalledTimes(1)
    })

    it("aborts the previous account's in-flight request so it can't block the new one", async () => {
      vi.mocked(pendingMutationCount).mockResolvedValue(1)
      vi.mocked(api.post).mockImplementation(
        (_url, _body, config) =>
          new Promise((_resolve, reject) => {
            config?.signal?.addEventListener?.("abort", () =>
              reject(new Error("canceled"))
            )
          })
      )
      vi.mocked(flushSync).mockImplementationOnce(async ({ sendSync }) => {
        await sendSync({ changes: [] })
        return EMPTY_RESULT
      })
      const view = renderWithProvider()
      await vi.waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))

      auth.user = { id: 2 }
      await act(async () => view.rerender())

      await vi.waitFor(() =>
        expect(vi.mocked(flushSync).mock.calls[1]?.[0].userId).toBe(2)
      )
    })

    it("ignores the previous account's late rate limit", async () => {
      const { user1 } = await switchAccountMidFlush(0)
      const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout")

      await act(async () => {
        await user1.enqueueOrCall(
          {
            entity: "task",
            id: 7,
            op: "update",
            payload: {},
            client_updated_at: "2026-12-31T00:00:00Z",
          },
          () =>
            Promise.reject(
              Object.assign(new Error("429"), {
                isAxiosError: true,
                response: { status: 429, headers: {}, data: {} },
              })
            )
        )
      })

      const delays = setTimeoutSpy.mock.calls.map(([, delay]) => delay)
      setTimeoutSpy.mockRestore()
      expect(delays).not.toContain(60_000)
    })
  })
})
