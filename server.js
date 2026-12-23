import http from 'http'
import fs from 'fs'
import path from 'path'

const PORT = Number(process.env.PORT) || 3000
const DATA_DIR = path.resolve('./data')

const ALLOWED_FILES = new Map([
    ['/all.json', 'all.json'],
    ['/raw.json', 'raw.json'],
    ['/sub.json', 'sub.json'],
    ['/dub.json', 'dub.json'],
    ['/data/all.json', 'all.json'],
    ['/data/raw.json', 'raw.json'],
    ['/data/sub.json', 'sub.json'],
    ['/data/dub.json', 'dub.json']
])

const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', `http://localhost:${PORT}`)
    const pathname = reqUrl.pathname

    res.setHeader('Content-Type', 'application/json; charset=utf-8')

    if (pathname === '/' || pathname === '/data' || pathname === '/data/') {
        res.writeHead(200)
        res.end(JSON.stringify({
            repository: 'https://github.com/SIMPLYAKIB/AnimeSchedules',
            endpoints: [
                '/data/all.json',
                '/data/raw.json',
                '/data/sub.json',
                '/data/dub.json'
            ]
        }, null, 2))
        return
    }

    const fileName = ALLOWED_FILES.get(pathname)
    if (!fileName) {
        res.writeHead(404)
        res.end(JSON.stringify({ error: 'Not found' }))
        return
    }

    const filePath = path.join(DATA_DIR, fileName)
    if (!fs.existsSync(filePath)) {
        res.writeHead(404)
        res.end(JSON.stringify({ error: 'File not found' }))
        return
    }

    res.writeHead(200)
    fs.createReadStream(filePath).pipe(res)
})

server.listen(PORT, '0.0.0.0', () => {
    console.log(`JSON data server listening on http://localhost:${PORT}`)
})
