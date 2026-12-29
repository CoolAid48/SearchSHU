import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { courses, search } from './catalog.js'

// Serve only these public assets. The dataset and future credentials stay server-side.
const assets = new Map([
  ['/', ['../public/index.html', 'text/html']],
  ['/about', ['../public/about.html', 'text/html']],
  ['/LICENSE', ['../LICENSE', 'text/plain']],
  ['/style.css', ['../public/style.css', 'text/css']],
  ['/campus.svg', ['../public/campus.svg', 'image/svg+xml']],
  ['/favicon.svg', ['../public/favicon.svg', 'image/svg+xml']],
  ['/app.js', ['./app.js', 'text/javascript']]
])

const server = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  try {
    if (req.method !== 'GET') return res.writeHead(405, { Allow: 'GET' }).end()
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (url.pathname === '/api/courses') {
      const matches = search(courses, url.searchParams)
      return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(matches))
    }
    const asset = assets.get(url.pathname)
    if (!asset) return res.writeHead(404).end('Not found')
    const [file, type] = asset
    const content = await readFile(new URL(file, import.meta.url))
    res.writeHead(200, { 'Content-Type': type + '; charset=utf-8' }).end(content)
  } catch {
    res.writeHead(500).end('Unable to load SearchSHU')
  }
})

const port = Number(process.env.PORT || 3000)
server.listen(port, '127.0.0.1', () => console.log('Open http://127.0.0.1:' + port))
