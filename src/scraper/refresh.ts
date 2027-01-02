import { setTimeout as delay } from 'node:timers/promises'
import { planImports } from './batch.js'
import type { Scope } from './snapshots.js'

export const refreshUsage =
  'Usage: npm run refresh:banner -- [--dry-run] [--full] [--every MINUTES] [<term> <subjects...>]'

export function refreshPlan(args: string[]) {
  const selection: string[] = []
  let minutes: number | undefined
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--every') {
      const value = args[++i]
      if (minutes !== undefined || !/^\d+$/.test(value) || Number(value) < 15 || Number(value) > 10080) {
        throw new Error('Choose an interval from 15 to 10080 minutes.')
      }
      minutes = Number(value)
    } else if (!['--dry-run','--full'].includes(args[i])) {
      selection.push(args[i])
    }
  }
  const jobs = selection.length ? planImports(selection).jobs : undefined
  return {minutes, jobs, full:args.includes('--full'), dryRun:args.includes('--dry-run')}
}

export function selectTargets(eligible: Scope[], requested?: Scope[]) {
  if (!requested) return eligible
  for (const job of requested) {
    if (!eligible.some(s => s.term === job.term && s.subject === job.subject)) {
      throw new Error(job.term + ' ' + job.subject + ' is view-only or has not been imported.')
    }
  }
  return requested
}

// Wait after completion, never overlap runs or retry a failed batch automatically.
export async function schedule(pass: () => Promise<boolean>, minutes?: number,
                               wait: (ms:number) => Promise<void> = delay) {
  while (await pass()) {
    if (!minutes) return
    console.log('Next refresh in ' + minutes + ' minutes. Press Ctrl+C to stop.')
    await wait(minutes * 60_000)
  }
}
