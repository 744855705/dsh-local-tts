/**
 * An exclusive lock file, with waiting instead of failing.
 *
 * Two things need it. Two providers preparing at once must compile the runtime once, and the build
 * is long enough that the second one cannot simply fail: it waits, then finds the binary already
 * there. A lock left behind by a killed process must not block the next attempt forever, so the
 * holder is recorded with its pid and a dead holder's lock is taken over.
 */
import { readFile, unlink, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { mkdir } from 'node:fs/promises'

/** What the lock file records. */
interface LockRecord {
  readonly pid: number
  readonly startedAt: number
  /** What the holder is doing, shown while another process waits. */
  readonly purpose: string
}

/** How often a waiter re-checks the lock. */
export const LOCK_POLL_MS = 1_000

/**
 * Whether a process is still alive.
 * @param pid - process id.
 * @returns true when a signal can reach it.
 */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM means the process exists but belongs to somebody else, which still counts as alive.
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** Wait without keeping the event loop busy. */
async function sleep(ms: number, signal: AbortSignal): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort)
      resolve()
    }, ms)
    const abort = (): void => {
      clearTimeout(timer)
      reject(signal.reason instanceof Error ? signal.reason : new Error('dsh-local-tts lock wait cancelled'))
    }
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
  })
}

/** Read a lock file, treating anything unreadable as absent. */
async function readLock(path: string): Promise<LockRecord | undefined> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, 'utf8'))
    if (typeof parsed !== 'object' || parsed === null) return undefined
    const record = parsed as Partial<LockRecord>
    if (typeof record.pid !== 'number') return undefined
    return { pid: record.pid, startedAt: record.startedAt ?? 0, purpose: record.purpose ?? 'unknown' }
  } catch {
    return undefined
  }
}

/**
 * Take the lock, waiting while somebody else holds it.
 *
 * Waiting is the point, not a fallback: the lock guards one shared compile, so the second caller
 * only has to arrive after the first one finishes.
 * @param path - lock file path.
 * @param purpose - what the caller is about to do, recorded for the waiter's log line.
 * @param signal - cancels the wait.
 * @param waitMs - how long to wait before giving up.
 * @returns releases the lock.
 * @throws when the caller cancels, or another process holds the lock past `waitMs`.
 */
export async function acquireLock(path: string, purpose: string, signal: AbortSignal, waitMs: number): Promise<() => Promise<void>> {
  const deadline = Date.now() + waitMs
  await mkdir(dirname(path), { recursive: true })
  for (;;) {
    signal.throwIfAborted()
    const held = await readLock(path)
    if (held === undefined) {
      const record: LockRecord = { pid: process.pid, startedAt: Date.now(), purpose }
      await writeFile(path, JSON.stringify(record), { flag: 'w' })
      // Re-read, so two writers that raced on a stale file agree on who won.
      const check = await readLock(path)
      if (check?.pid === process.pid) {
        return async () => { await unlink(path).catch(() => {}) }
      }
    } else if (held.pid !== process.pid && !alive(held.pid)) {
      // The holder died without releasing; its work is not coming, so the lock is taken over.
      await unlink(path).catch(() => {})
      continue
    }
    if (Date.now() >= deadline) {
      throw new Error(`dsh-local-tts waited ${Math.round(waitMs / 1000)}s for the shared runtime lock held by ${held?.purpose ?? 'another process'}`)
    }
    await sleep(LOCK_POLL_MS, signal)
  }
}

/**
 * Whether a lock file is present right now.
 * @param path - lock file path.
 * @returns true when some process is working.
 */
export function lockHeld(path: string): boolean {
  return existsSync(path)
}

/** Conventional location of the shared runtime lock for one data root. */
export function runtimeLockPath(dataRoot: string): string {
  return join(dataRoot, 'runtime.lock')
}
