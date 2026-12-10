import { describe, it, expect } from "vitest"
import { reducer } from "./use-toast"

describe("use-toast reducer", () => {
  it("evicts dismissed toasts before active toasts when TOAST_LIMIT is exceeded", () => {
    let state = { toasts: [] as Parameters<typeof reducer>[0]["toasts"] }

    state = reducer(state, {
      type: "ADD_TOAST",
      toast: { id: "1", title: "Active 1", open: true },
    })
    state = reducer(state, {
      type: "ADD_TOAST",
      toast: { id: "2", title: "Active 2", open: true },
    })
    state = reducer(state, {
      type: "ADD_TOAST",
      toast: { id: "3", title: "Dismissed 3", open: true },
    })

    // Mark toast 3 closed without scheduling an unmanaged removal timer
    state = reducer(state, {
      type: "UPDATE_TOAST",
      toast: { id: "3", open: false },
    })

    // Adding toast 4 should evict dismissed toast 3, not active toast 1
    state = reducer(state, {
      type: "ADD_TOAST",
      toast: { id: "4", title: "Active 4", open: true },
    })

    expect(state.toasts.map((t) => t.id)).toEqual(["4", "2", "1"])
  })
})
