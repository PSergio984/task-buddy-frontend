import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import type { NextRequest } from "next/server"
import { GET, POST } from "./route"

function makeRequest(
  url: string,
  init: {
    method?: string
    headers?: Record<string, string>
    body?: string
    signal?: AbortSignal
  } = {}
): NextRequest {
  const headers = new Headers(init.headers)
  const controller = new AbortController()
  const signal = init.signal ?? controller.signal
  const parsed = new URL(url)

  return {
    method: init.method ?? "GET",
    headers,
    signal,
    nextUrl: {
      pathname: parsed.pathname,
      search: parsed.search,
    },
    arrayBuffer: async () =>
      init.body
        ? new TextEncoder().encode(init.body).buffer
        : new ArrayBuffer(0),
  } as unknown as NextRequest
}

describe("Next.js /api/[...path] proxy route", () => {
  const originalFetch = globalThis.fetch

  beforeEach(() => {
    vi.restoreAllMocks()
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it("forwards origin and referer headers and request.signal to upstream fetch", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    )
    globalThis.fetch = fetchMock as typeof fetch

    const controller = new AbortController()
    const req = makeRequest("http://localhost:3000/api/v1/tasks/?limit=10", {
      method: "POST",
      headers: {
        origin: "http://localhost:3000",
        referer: "http://localhost:3000/tasks",
        "content-type": "application/json",
      },
      body: JSON.stringify({ title: "Test" }),
      signal: controller.signal,
    })

    const res = await POST(req, {
      params: Promise.resolve({ path: ["v1", "tasks"] }),
    })

    expect(res.status).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [, options] = fetchMock.mock.calls[0] as [string, RequestInit]
    const forwardedHeaders = options.headers as Headers
    expect(forwardedHeaders.get("origin")).toBe("http://localhost:3000")
    expect(forwardedHeaders.get("referer")).toBe("http://localhost:3000/tasks")
    expect(options.signal).toBe(controller.signal)
  })

  it("returns 502 JSON and logs error when upstream fetch fails with a network error", async () => {
    const networkErr = new TypeError("fetch failed: ECONNREFUSED")
    const fetchMock = vi.fn().mockRejectedValue(networkErr)
    globalThis.fetch = fetchMock as typeof fetch
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})

    const req = makeRequest("http://localhost:3000/api/v1/users/me")
    const res = await GET(req, {
      params: Promise.resolve({ path: ["v1", "users", "me"] }),
    })

    expect(res.status).toBe(502)
    await expect(res.json()).resolves.toEqual({
      detail: "Upstream backend unavailable",
    })
    expect(errorSpy).toHaveBeenCalledWith(
      "Upstream fetch failed:",
      "/api/v1/users/me",
      networkErr
    )
  })

  it("returns 499 cleanly when upstream fetch rejects due to request abort", async () => {
    const controller = new AbortController()
    const abortError = new DOMException(
      "The operation was aborted.",
      "AbortError"
    )
    const fetchMock = vi.fn().mockImplementation(() => {
      controller.abort()
      return Promise.reject(abortError)
    })
    globalThis.fetch = fetchMock as typeof fetch
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})

    const req = makeRequest("http://localhost:3000/api/v1/tasks/", {
      signal: controller.signal,
    })
    const res = await GET(req, {
      params: Promise.resolve({ path: ["v1", "tasks"] }),
    })

    expect(res.status).toBe(499)
    expect(errorSpy).not.toHaveBeenCalled()
  })

  it("returns 499 cleanly when client aborts while reading request body", async () => {
    const controller = new AbortController()
    const abortError = new DOMException(
      "The operation was aborted.",
      "AbortError"
    )
    const fetchMock = vi.fn()
    globalThis.fetch = fetchMock as typeof fetch

    const req = makeRequest("http://localhost:3000/api/v1/tasks/", {
      method: "POST",
      signal: controller.signal,
    })
    vi.spyOn(req, "arrayBuffer").mockImplementation(() => {
      controller.abort()
      return Promise.reject(abortError)
    })

    const res = await POST(req, {
      params: Promise.resolve({ path: ["v1", "tasks"] }),
    })

    expect(res.status).toBe(499)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
