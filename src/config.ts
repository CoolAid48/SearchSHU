import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const dataDir = resolve(process.env.SEARCHSHU_DATA_DIR || fileURLToPath(new URL('../data/',import.meta.url)))
export const backupDir = resolve(process.env.SEARCHSHU_BACKUP_DIR || resolve(dataDir,'backups'))
export function integer(name:string, fallback:number, min:number, max:number) {
  const n = Number(process.env[name] ?? fallback)
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(name+' must be an integer from '+min+' to '+max)
  return n
}
export const seatMinutes = integer('SEAT_REFRESH_MINUTES',120,15,10080)
export const staleMinutes = integer('STALE_SEAT_MINUTES',2*seatMinutes,15,40320)
export function log(event:string, fields:Record<string,unknown>={}) {
  console.log(JSON.stringify({at:new Date().toISOString(),event,...fields}))
}
