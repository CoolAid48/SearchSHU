// This is the public SHU class search entry page, not an authenticated session.
export const bannerSearch='https://bannerapps.shu.edu/StudentRegistrationSsb/ssb/term/termSelection?mode=search'
export type BannerHealth = {
  status:'available'|'unreachable'|'unexpected'|'limited'|'unavailable'|'paused'
  checkedAt:number|null
  httpStatus?:number
}

const interval=5*60_000
export function bannerMonitor(request:typeof fetch=fetch, now=Date.now) {
  let cached:BannerHealth|undefined
  let next=0
  let running:Promise<BannerHealth>|undefined
  async function probe():Promise<BannerHealth> {
    try {
      const response=await request(bannerSearch,{
        signal:AbortSignal.timeout(6500), redirect:'manual', headers:{Accept:'text/html'}
      })
      const httpStatus=response.status
      const retry=response.headers.get('retry-after')
      if (retry) {
        const at=/^\d+$/.test(retry)?now()+Number(retry)*1000:Date.parse(retry)
        if (Number.isFinite(at)) next=Math.max(next,at)
      }
      if (httpStatus!==200 || !response.headers.get('content-type')?.toLowerCase().includes('text/html')) {
        await response.body?.cancel()
        const status=httpStatus===429?'limited':httpStatus>=500?'unavailable':'unexpected'
        return {status,httpStatus,checkedAt:now()}
      }
      const html=await response.text()
      const valid=/<input\b[^>]*\bid=["']txt_term["']/i.test(html) && /<button\b[^>]*\bid=["']term-go["']/i.test(html)
      return {status:valid?'available':'unexpected',checkedAt:now(),httpStatus}
    } catch {
      return {status:'unreachable',checkedAt:now()}
    }
  }
  // One shared result for every user. Refresh never forces an upstream request.
  return async (hold=false):Promise<BannerHealth>=>{
    if (running) return running
    if (cached && now()<next) return cached
    if (hold) return {status:'paused',checkedAt:null}
    running=probe().then(result=>{
      next=Math.max(next,now()+interval)
      cached=result
      return result
    }).finally(()=>{running=undefined})
    return running
  }
}
