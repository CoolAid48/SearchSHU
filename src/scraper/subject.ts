import type { Browser, BrowserContext, Page } from 'playwright-core'
import type { Scope } from './snapshots.js'

// Changing page size costs one extra search. Only do it when it saves requests.
export async function firstSubjectPage(
  request:Scope, first:unknown, expand:()=>Promise<unknown>
):Promise<unknown> {
  type Row={term:string,subject:string,courseReferenceNumber:string}
  type Results={success:boolean,pathMode:string,pageOffset:number,totalCount:number,data:Row[]}
  const page=first as Results
  if (page?.success!==true || page.pathMode!=='search' || page.pageOffset!==0 ||
      !Array.isArray(page.data) || !page.data.length || page.data.length>=50 ||
      !Number.isSafeInteger(page.totalCount) ||
      Math.ceil(page.totalCount/page.data.length)<=1+Math.ceil(page.totalCount/50)) return first
  if (page.data.some(r=>r.term!==request.term || r.subject!==request.subject ||
      typeof r.courseReferenceNumber!=='string' || !/^\d{5}$/.test(r.courseReferenceNumber))) {
    throw new Error('Banner returned a different term or subject, or an invalid CRN.')
  }
  const larger=await expand() as Results
  if (larger?.success!==true || larger.pathMode!=='search' || larger.pageOffset!==0 ||
      larger.totalCount!==page.totalCount || !Array.isArray(larger.data) ||
      larger.data.length!==Math.min(50,page.totalCount) ||
      page.data.some((r,i)=>larger.data[i]?.courseReferenceNumber!==r.courseReferenceNumber)) {
    throw new Error('Banner pagination changed while expanding the subject search.')
  }
  return larger
}

// The worker is serial. Reuse Chromium and its static asset cache while rotating
// pages and guest cookies. Never carry a context across terms or failed jobs.
export class SubjectBrowser {
  private browser?:Browser
  private context?:BrowserContext
  private term?:string
  constructor(private launch:()=>Promise<Browser>) {}

  async visit<T>(term:string, read:(page:Page)=>Promise<T>) {
    if (!this.browser?.isConnected()) {
      this.context=undefined
      this.browser=await this.launch()
    }
    try {
      if (this.term!==term || !this.context) {
        await this.context?.close()
        this.context=await this.browser.newContext({acceptDownloads:false})
        this.term=term
      } else {
        await this.context.clearCookies()
      }
      const page=await this.context.newPage()
      try { return await read(page) }
      finally { await page.close() }
    } catch (error) {
      await this.close()
      throw error
    }
  }

  async close() {
    const browser=this.browser
    this.context=undefined
    this.browser=undefined
    await browser?.close().catch(()=>{})
  }
}
