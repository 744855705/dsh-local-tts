import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { acquireLock } from '../src/runtime/lock.ts'

describe('the shared runtime lock', () => {
  it('waits for a live holder instead of starting a second build', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-local-tts-lock-'))
    const path = join(dir, 'runtime.lock')
    try {
      await tools_write(path, JSON.stringify({ pid: process.pid, startedAt: Date.now(), purpose: 'build hip' }))
      const started = Date.now()
      // The holder is this live process, so the lock is never taken over: the call has to wait out its
      // deadline and then report the wait instead of starting a second build.
      await expect(acquireLock(path, 'build hip', new AbortController().signal, 500)).rejects.toThrow(/waited/)
      expect(Date.now() - started).toBeGreaterThan(900)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('takes over a lock whose holder is gone', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-local-tts-lock-'))
    const path = join(dir, 'runtime.lock')
    try {
      // pid 1 exists but is not ours; a pid that cannot be signalled at all is what a dead holder looks like.
      await tools_write(path, JSON.stringify({ pid: 2 ** 22 + 7, startedAt: 0, purpose: 'gone' }))
      const release = await acquireLock(path, 'build hip', new AbortController().signal, 5_000)
      const held = JSON.parse(await readFile(path, 'utf8')) as { pid: number }
      expect(held.pid).toBe(process.pid)
      await release()
      await expect(readFile(path, 'utf8')).rejects.toThrow()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

/** Write without importing fs twice; keeps the spec readable. */
async function tools_write(path: string, text: string): Promise<void> {
  const { writeFile } = await import('node:fs/promises')
  await writeFile(path, text)
}
