// Fixed-window, per-client API limit. Bound both key lifetime and memory.
export function rateLimiter(limit:number) {
  const hits = new Map<string,number>()
  let windowEnd=0
  return (client:string,now=Date.now())=>{
    if (now>=windowEnd) {
      hits.clear()
      windowEnd=now+60000
    }
    const count = hits.get(client) ?? 0
    if (count>=limit || (!count && hits.size>=20000)) return Math.ceil((windowEnd-now)/1000)
    hits.set(client,count+1)
    return 0
  }
}
