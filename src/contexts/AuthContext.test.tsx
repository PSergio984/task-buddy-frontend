import { renderHook, act, waitFor } from "@testing-library/react"
import { describe, it, expect, vi, beforeEach } from "vitest"
import type { ReactNode } from "react"
import axios from "axios"
import { AuthProvider, useAuth } from "./AuthContext"
import { api } from "@/lib/api"
import { queryClient } from "@/lib/query-client"
import { clearMutations } from "@/lib/sync-queue"

vi.mock("@/lib/api", () => ({
  api: {
    post: vi.fn(),
    get: vi.fn(),
  },
}))

vi.mock("@/lib/sync-queue", () => ({
  clearMutations: vi.fn(),
}))

vi.mock("@/lib/query-client", () => ({
  queryClient: {
    clear: vi.fn(),
  },
}))

describe("AuthContext", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    globalThis.localStorage.clear()
  })

  it("submits email with preserved plus tags to token endpoint and refreshes profile", async () => {
    const postSpy = vi.spyOn(api, "post").mockResolvedValueOnce({
      data: {
        id: "user-123",
        username: "user+tag@example.com",
        email: "user+tag@example.com",
      },
    })
    const getSpy = vi.spyOn(api, "get").mockResolvedValue({
      data: {
        id: "user-123",
        username: "user+tag@example.com",
        email: "user+tag@example.com",
        confirmed: true,
      },
    })

    const wrapper = ({ children }: { children: ReactNode }) => (
      <AuthProvider>{children}</AuthProvider>
    )

    const { result } = renderHook(() => useAuth(), { wrapper })

    await act(async () => {
      await result.current.login({
        username: "user+tag@example.com",
        password: "SecretPassword123!",
      })
    })

    expect(postSpy).toHaveBeenCalledTimes(1)
    const [url, body] = postSpy.mock.calls[0]
    expect(url).toBe("/api/v1/users/token")
    expect(body).toBeInstanceOf(URLSearchParams)
    expect((body as URLSearchParams).get("username")).toBe(
      "user+tag@example.com"
    )
    expect((body as URLSearchParams).get("password")).toBe("SecretPassword123!")
    expect(getSpy).toHaveBeenCalledWith("/api/v1/users/me")
    expect(result.current.user?.email_confirmed).toBe(true)
  })

  it("clears query cache and queued mutations when startup refreshUser returns 401 for an expired session", async () => {
    globalThis.localStorage.setItem(
      "auth_user",
      JSON.stringify({ id: "expired-user-1", username: "stale" })
    )
    const unauthorizedErr = Object.assign(new Error("Unauthorized"), {
      isAxiosError: true,
      response: { status: 401, data: {} },
    })
    vi.spyOn(axios, "isAxiosError").mockReturnValue(true)
    vi.spyOn(api, "get").mockRejectedValueOnce(unauthorizedErr)

    const wrapper = ({ children }: { children: ReactNode }) => (
      <AuthProvider>{children}</AuthProvider>
    )

    const { result } = renderHook(() => useAuth(), { wrapper })

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })

    expect(result.current.user).toBeNull()
    expect(queryClient.clear).toHaveBeenCalled()
    expect(clearMutations).toHaveBeenCalledWith("expired-user-1")
  })
  describe("when another tab changes the stored session", () => {
    async function signedInAsUser1() {
      vi.spyOn(api, "get").mockResolvedValue({
        data: { id: 1, username: "alice", email: "alice@example.com" },
      })
      const { result } = renderHook(() => useAuth(), {
        wrapper: ({ children }: { children: ReactNode }) => (
          <AuthProvider>{children}</AuthProvider>
        ),
      })
      await waitFor(() => expect(result.current.user?.username).toBe("alice"))
      return result
    }

    function storeFromAnotherTab(user: object | null) {
      if (user) localStorage.setItem("auth_user", JSON.stringify(user))
      else localStorage.removeItem("auth_user")
      act(() => {
        globalThis.dispatchEvent(
          new StorageEvent("storage", { key: "auth_user" })
        )
      })
    }

    it("adopts the new account and drops the old account's cache", async () => {
      const result = await signedInAsUser1()
      const { user } = result.current

      storeFromAnotherTab({ ...user, id: 2, username: "bob" })

      expect(result.current.user?.username).toBe("bob")
      expect(queryClient.clear).toHaveBeenCalledTimes(1)
    })

    it("signs out when the other tab signed out", async () => {
      const result = await signedInAsUser1()

      storeFromAnotherTab(null)

      expect(result.current.user).toBeNull()
      expect(queryClient.clear).toHaveBeenCalledTimes(1)
    })

    it("keeps the cache when the same account is stored again", async () => {
      const result = await signedInAsUser1()

      storeFromAnotherTab(result.current.user)

      expect(result.current.user?.username).toBe("alice")
      expect(queryClient.clear).not.toHaveBeenCalled()
    })

    it.each([
      ["success", undefined],
      ["401", { isAxiosError: true, response: { status: 401, data: {} } }],
    ])(
      "ignores the old account's late profile response (%s)",
      async (_case, error) => {
        const result = await signedInAsUser1()
        const alice = result.current.user
        let settle!: () => void
        vi.spyOn(axios, "isAxiosError").mockReturnValue(true)
        vi.spyOn(api, "get").mockImplementationOnce(
          () =>
            new Promise((resolve, reject) => {
              settle = () => (error ? reject(error) : resolve({ data: alice }))
            })
        )
        const refresh = result.current.refreshUser()
        await waitFor(() => expect(settle).toBeDefined())
        storeFromAnotherTab({ ...alice, id: "2", username: "bob" })

        await act(async () => {
          settle()
          await refresh
        })

        expect(result.current.user?.username).toBe("bob")
        expect(localStorage.getItem("auth_user")).toContain("bob")
        expect(clearMutations).not.toHaveBeenCalled()
      }
    )
  })
})
