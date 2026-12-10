import { del, get, set } from "idb-keyval"
import { createUuid } from "@/lib/utils"

export type SyncEntity = "task" | "subtask" | "project"
export type SyncOp = "update" | "delete"

export interface PendingMutation {
  queueId: string
  entity: SyncEntity
  id: number
  op: SyncOp
  payload: Record<string, unknown>
  client_updated_at: string
}

export type UserId = number | string

function queueKey(userId: UserId): string {
  return `sync-pending-mutations:${userId}`
}

let tail: Promise<unknown> = Promise.resolve()

function serialized<T>(op: () => Promise<T>): Promise<T> {
  const run = tail.then(async () => {
    if (typeof navigator !== "undefined" && navigator.locks?.request) {
      return (await navigator.locks.request("task-buddy-sync-queue", op)) as T
    }
    return op()
  })
  tail = run.catch(() => {})
  return run
}

async function readQueue(userId: UserId): Promise<PendingMutation[]> {
  const stored = await get<PendingMutation[]>(queueKey(userId))
  return Array.isArray(stored) ? stored : []
}

export function listMutations(userId: UserId): Promise<PendingMutation[]> {
  return serialized(() => readQueue(userId))
}

export function enqueueMutation(
  userId: UserId,
  mutation: Omit<PendingMutation, "queueId">
): Promise<void> {
  return serialized(async () => {
    const current = await readQueue(userId)
    current.push({ ...mutation, queueId: createUuid() })
    await set(queueKey(userId), current)
  })
}

export function removeMutations(
  userId: UserId,
  queueIds: string[]
): Promise<void> {
  return serialized(async () => {
    const toRemove = new Set(queueIds)
    const current = await readQueue(userId)
    await set(
      queueKey(userId),
      current.filter((m) => !toRemove.has(m.queueId))
    )
  })
}

export function pendingMutationCount(userId: UserId): Promise<number> {
  return serialized(async () => (await readQueue(userId)).length)
}

export function clearMutations(userId: UserId): Promise<void> {
  return serialized(() => del(queueKey(userId)))
}
