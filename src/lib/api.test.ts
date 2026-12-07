import { describe, it, expect, vi, afterEach } from "vitest"
import type { AxiosResponse, InternalAxiosRequestConfig } from "axios"
import { api, notificationsApi } from "./api"

const ok = (
  config: InternalAxiosRequestConfig,
  data: unknown = []
): AxiosResponse => ({
  status: 200,
  statusText: "OK",
  headers: {},
  config,
  data,
})

describe("api interceptors & notificationsApi", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("sets X-Idempotency-Key synchronously on POST even when crypto.subtle is unavailable", async () => {
    const subtleSpy = vi.spyOn(globalThis, "crypto", "get").mockReturnValue({
      randomUUID: undefined,
      getRandomValues: (arr: Uint8Array) => {
        arr.fill(7)
        return arr
      },
    } as unknown as Crypto)

    let sentKey: unknown
    await api.post(
      "/api/v1/tasks/",
      { title: "HTTP LAN" },
      {
        adapter: async (config) => {
          sentKey = config.headers["X-Idempotency-Key"]
          return ok(config, { ok: true })
        },
      }
    )

    expect(typeof sentKey).toBe("string")
    expect((sentKey as string).length).toBeGreaterThan(10)
    subtleSpy.mockRestore()
  })

  it("does not dispatch auth:unauthorized on 401 from /api/v1/users/me, but does for other endpoints", async () => {
    const handler = vi.fn()
    globalThis.addEventListener("auth:unauthorized", handler)

    try {
      await expect(
        api.get("/api/v1/users/me", {
          adapter: async (config) => {
            throw {
              config,
              response: {
                status: 401,
                statusText: "Unauthorized",
                headers: {},
                config,
                data: {},
              },
            }
          },
        })
      ).rejects.toBeDefined()

      expect(handler).not.toHaveBeenCalled()

      await expect(
        api.get("/api/v1/tasks/", {
          adapter: async (config) => {
            throw {
              config,
              response: {
                status: 401,
                statusText: "Unauthorized",
                headers: {},
                config,
                data: {},
              },
            }
          },
        })
      ).rejects.toBeDefined()

      expect(handler).toHaveBeenCalledTimes(1)
    } finally {
      globalThis.removeEventListener("auth:unauthorized", handler)
    }
  })

  it("maps notificationsApi.list offset/read params to backend skip/is_read params", async () => {
    let capturedParams: unknown
    const prevAdapter = api.defaults.adapter
    api.defaults.adapter = async (config) => {
      capturedParams = config.params
      return ok(config, [])
    }

    try {
      await notificationsApi.list({ limit: 15, offset: 30, read: false })
      expect(capturedParams).toEqual({
        limit: 15,
        skip: 30,
        is_read: false,
      })
    } finally {
      api.defaults.adapter = prevAdapter
    }
  })
})
