import { beforeAll, describe, expect, it, vi } from "vitest"
import {
  NetworkOnly,
  StaleWhileRevalidate,
  type RuntimeCaching,
  type SerwistOptions,
} from "serwist"

const captured = vi.hoisted(() => ({ options: {} as SerwistOptions }))

vi.mock("serwist", async (importOriginal) => ({
  ...(await importOriginal<typeof import("serwist")>()),
  Serwist: class {
    constructor(options: SerwistOptions) {
      captured.options = options
    }
    addEventListeners() {}
  },
}))

const deleteCache = vi.fn(async () => true)

/** First rule wins, mirroring Serwist's registration-order matching. */
function ruleFor(href: string): RuntimeCaching | undefined {
  const url = new URL(href)
  const request = new Request(href)
  const sameOrigin = url.origin === "https://app.test"
  return captured.options.runtimeCaching?.find(({ matcher }) => {
    if (typeof matcher === "function") {
      return matcher({ url, request, sameOrigin, event: {} as ExtendableEvent })
    }
    const match = new RegExp(matcher).exec(href)
    return match !== null && (sameOrigin || match.index === 0)
  })
}

describe("service worker account isolation", () => {
  beforeAll(async () => {
    // defaultCache is a catch-all NetworkOnly outside production.
    vi.stubEnv("NODE_ENV", "production")
    vi.stubGlobal("caches", { delete: deleteCache })
    await import("./sw")
    vi.unstubAllEnvs()
  })

  it.each([
    "https://app.test/api/v1/tasks/",
    "https://app.test/api/v1/users/me",
    "https://backend.test/api/v1/tasks/",
  ])("never stores the authenticated response for %s", (href) => {
    expect(ruleFor(href)?.handler).toBeInstanceOf(NetworkOnly)
  })

  it("keeps the default runtime caching for non-API assets", () => {
    expect(ruleFor("https://app.test/icons/icon.png")?.handler).toBeInstanceOf(
      StaleWhileRevalidate
    )
  })

  it("purges API responses cached by earlier service worker versions", async () => {
    let work: Promise<unknown> | undefined
    const event = Object.assign(new Event("activate"), {
      waitUntil: (promise: Promise<unknown>) => {
        work = promise
      },
    })
    self.dispatchEvent(event)
    await work

    expect(deleteCache.mock.calls).toEqual([["apis"], ["cross-origin"]])
  })
})
