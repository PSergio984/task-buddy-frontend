import { NextResponse } from "next/server"
import type { NextRequest } from "next/server"

const BACKEND_URL = process.env.BACKEND_URL || "http://127.0.0.1:8000"

const FORWARD_HEADERS = [
  "content-type",
  "authorization",
  "x-idempotency-key",
  "accept",
  "if-match",
  "prefer",
  "origin",
  "referer",
  // Trusted proxy chain: Vercel (prod) overwrites x-forwarded-for with the
  // real client IP before this handler runs; local dev is single-user.
  "x-forwarded-for",
]

const FORWARD_RESPONSE_HEADERS = [
  "content-type",
  "cache-control",
  "etag",
  "location",
  "www-authenticate",
  "x-ratelimit-limit",
  "x-ratelimit-remaining",
  "x-ratelimit-reset",
  "retry-after",
  // Lets the backend's X-Accel-Buffering: no reach the client on SSE streams.
  "x-accel-buffering",
]

async function handler(
  request: NextRequest,
  ctx: { params: Promise<{ path: string[] }> }
) {
  await ctx.params
  // Preserve the incoming pathname exactly (including trailing slashes) so the
  // backend matches its registered routes directly, without redirects.
  const backendPath = `${request.nextUrl.pathname}${request.nextUrl.search}`

  const headers = new Headers()
  const cookie = request.headers.get("cookie")
  if (cookie) headers.set("cookie", cookie)
  for (const name of FORWARD_HEADERS) {
    const value = request.headers.get(name)
    if (value) headers.set(name, value)
  }

  let upstream: Response
  try {
    const body =
      request.method === "GET" || request.method === "HEAD"
        ? undefined
        : await request.arrayBuffer()

    upstream = await fetch(BACKEND_URL + backendPath, {
      method: request.method,
      headers,
      body,
      redirect: "follow",
      signal: request.signal,
    })
  } catch (err) {
    if (
      request.signal.aborted ||
      (err instanceof Error && err.name === "AbortError")
    ) {
      return new NextResponse(null, { status: 499 })
    }
    console.error("Upstream fetch failed:", backendPath, err)
    return NextResponse.json(
      { detail: "Upstream backend unavailable" },
      { status: 502 }
    )
  }

  const responseHeaders = new Headers()
  for (const [name, value] of upstream.headers) {
    if (name.toLowerCase() === "set-cookie") {
      responseHeaders.append("set-cookie", value)
    } else if (FORWARD_RESPONSE_HEADERS.includes(name.toLowerCase())) {
      responseHeaders.set(name, value)
    }
  }

  // Pass the body through without buffering so SSE streams stay incremental.
  return new NextResponse(upstream.body, {
    status: upstream.status,
    headers: responseHeaders,
  })
}

export {
  handler as GET,
  handler as POST,
  handler as PUT,
  handler as PATCH,
  handler as DELETE,
  handler as OPTIONS,
}
