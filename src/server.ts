import { bannerMonitor } from './banner-health.js'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { isIP } from 'node:net'
import { dataDir,integer,log } from './config.js'
import { rateLimiter } from './limits.js'
import { workerStatus } from './database/maintenance.js'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { createSearch } from './search.js'
import { openDatabase } from './database/store.js'
import { importProgress } from './database/progress.js'
import { seatHistory } from './database/seats.js'

const db = openDatabase()
const bannerCheck = bannerMonitor()
const {search, summaries, terms} = createSearch(db)
// SQLite changes data_version when another connection commits an import.
const version = db.prepare('PRAGMA data_version')
let termVersion = -1
let termData = '[]'
function termJSON() {
  const {data_version} = version.get() as {data_version:number}
  if (termVersion !== data_version) {
    termData = JSON.stringify(terms())
    termVersion = data_version
  }
  return termData
}
if (termJSON() === '[]') console.log('No imports yet. Run npm run db:setup or npm run import:banner -- <term> <subject>.')

// Serve only these public assets. The dataset and future credentials stay server-side.
const assets = new Map([
  ['/', ['../public/index.html', 'text/html']],
  ['/status', ['../public/status.html', 'text/html']],
  ['/status.js', ['./status.js', 'text/javascript']],
  ['/status.css', ['../public/status.css', 'text/css']],
  ['/about', ['../public/about.html', 'text/html']],
  ['/LICENSE', ['../LICENSE', 'text/plain']],
  ['/style.css', ['../public/style.css', 'text/css']],
  ['/campus.svg', ['../public/campus.svg', 'image/svg+xml']],
  ['/favicon.svg', ['../public/favicon.svg', 'image/svg+xml']],
  ['/saved.js', ['./saved.js', 'text/javascript']],
  ['/instructors.js', ['./instructors.js', 'text/javascript']],
  ['/profiles.js', ['./profiles.js', 'text/javascript']],
  ['/schedule.js', ['./schedule.js', 'text/javascript']],
  ['/app.js', ['./app.js', 'text/javascript']]
])

async function publicPage(file:string) {
  const read = (path:string)=>readFile(new URL(path,import.meta.url),'utf8')
  const [page,header,footer,planner] = await Promise.all([
    read(file), read('../public/header.html'), read('../public/footer.html'), read('../public/planner.html')
  ])
  return page.replace('  <!-- site header -->',()=>header)
    .replace('  <!-- site footer -->',()=>footer)
    .replace('  <!-- planner -->',()=>planner)
}

const limit = rateLimiter(integer('API_LIMIT_PER_MINUTE',180,1,100000))
const trustProxy = process.env.TRUST_PROXY === 'true'
const ping = db.prepare('SELECT id FROM maintenance WHERE id=1')
const server = createServer(async (req, res) => {
  const started = Date.now()
  let route = 'unknown'
  res.on('finish',()=>{
    if (route!=='/healthz' || res.statusCode>=400) log('request',{route,status:res.statusCode,ms:Date.now()-started})
  })
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options','nosniff')
  res.setHeader('Referrer-Policy','no-referrer')
  res.setHeader('Content-Security-Policy',"default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
  res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=()')
  try {
    if (req.method !== 'GET') return res.writeHead(405, { Allow: 'GET' }).end()
    if ((req.url?.length ?? 0)>4096) return res.writeHead(414).end()
    let url:URL
    try { url = new URL(req.url ?? '/', 'http://localhost') }
    catch { return res.writeHead(400).end() }
    const path = url.pathname
    if (assets.has(path) || ['/api/terms','/api/courses','/api/course','/api/seat-history','/api/status','/api/banner-status','/healthz'].includes(path)) route=path
    if (path==='/healthz') {
      const ok=!!ping.get()
      return res.writeHead(ok?200:503,{'Content-Type':'application/json'}).end(JSON.stringify({ok}))
    }
    if (path.startsWith('/api/')) {
      const real = req.headers['x-real-ip']
      const client = trustProxy && typeof real==='string' && isIP(real) ? real : req.socket.remoteAddress ?? 'unknown'
      const wait = limit(client)
      if (wait) return res.writeHead(429,{'Retry-After':wait}).end('Too many requests')
    }
    if (path==='/api/banner-status') {
      const held=existsSync(join(dataDir,'pause-import')) || (workerStatus(db).retryAt ?? 0)>Date.now()
      const result=await bannerCheck(held)
      return res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(result))
    }
    if (url.pathname === '/api/status') {
      return res.writeHead(200, { 'Content-Type':'application/json' }).end(JSON.stringify({...importProgress(db),worker:workerStatus(db),asOf:Date.now()}))
    }
    if (url.pathname === '/api/terms') {
      return res.writeHead(200, { 'Content-Type': 'application/json' }).end(termJSON())
    }
    if (url.pathname === '/api/seat-history') {
      const term = url.searchParams.get('term') ?? ''
      const crn = url.searchParams.get('crn') ?? ''
      if (!/^\d{6}$/.test(term) || !/^\d{5}$/.test(crn)) return res.writeHead(400).end('Invalid term or CRN')
      return res.writeHead(200, { 'Content-Type':'application/json' }).end(JSON.stringify(seatHistory(db,term,crn)))
    }
    if (url.pathname === '/api/course') {
      if (!url.searchParams.get('code')?.trim()) return res.writeHead(400).end('Missing course code')
      const [course] = search(url.searchParams)
      if (!course) return res.writeHead(404).end('No matching course')
      return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(course))
    }
    if (url.pathname === '/api/courses') {
      const matches = url.searchParams.get('summary') === '1' ? summaries(url.searchParams) : search(url.searchParams)
      return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(matches))
    }
    const asset = assets.get(url.pathname)
    if (!asset) return res.writeHead(404).end('Not found')
    const [file, type] = asset
    const content = type==='text/html'
      ? await publicPage(file)
      : await readFile(new URL(file, import.meta.url))
    res.writeHead(200, { 'Content-Type': type + '; charset=utf-8' }).end(content)
  } catch (error) {
    log('request.error',{route,type:error instanceof Error?error.name:'unknown'})
    res.writeHead(route==='/healthz'?503:500).end('Unable to load SearchSHU')
  }
})

const port = integer('PORT',3000,1,65535)
const host = process.env.HOST || '127.0.0.1'
server.on('close', () => db.close())
server.listen(port,host,()=>log('listening',{host,port}))
for (const signal of ['SIGTERM','SIGINT']) process.once(signal,()=>server.close())
