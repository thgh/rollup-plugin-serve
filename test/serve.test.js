import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { get } from 'node:http'
import { mkdtemp, writeFile, mkdir, rm } from 'node:fs/promises'
import { join, win32, resolve, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { isInsideContentBase, isRejectedUrlPath } from '../src/path-security.js'

const require = createRequire(import.meta.url)

let serveCjs
let serveEsm

before(async () => {
  serveCjs = require('../dist/index.cjs')
  serveEsm = (await import('../dist/index.mjs')).default
})

function request(port, path, host = 'localhost') {
  return new Promise((resolvePromise, reject) => {
    get({ hostname: host, port, path, method: 'GET' }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => {
        resolvePromise({
          statusCode: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8')
        })
      })
    }).on('error', reject)
  })
}

function startServer(serveFn, options) {
  return new Promise((resolvePromise) => {
    const plugin = serveFn({
      verbose: false,
      ...options,
      onListening(server) {
        resolvePromise({
          plugin,
          server,
          port: server.address().port,
          address: server.address()
        })
      }
    })
    plugin.generateBundle()
  })
}

function assertNoAbsolutePath(body, absoluteHint) {
  assert.ok(!body.includes(absoluteHint), 'response must not leak absolute path')
  assert.match(body, /\(rollup-plugin-serve\)$/)
}

function runSuite(label, getServe) {
  describe(label, () => {
    let tempDir
    let secondaryDir
    let port
    let httpServer

    before(async () => {
      tempDir = await mkdtemp(join(tmpdir(), 'rollup-serve-'))
      secondaryDir = await mkdtemp(join(tmpdir(), 'rollup-serve-2-'))
      await writeFile(join(tempDir, 'hello.txt'), 'hello')
      await mkdir(join(tempDir, 'subdir'), { recursive: true })
      await writeFile(join(tempDir, 'subdir', 'index.html'), '<p>dir index</p>')
      await writeFile(join(secondaryDir, 'only-here.txt'), 'fallback-content')
      const started = await startServer(getServe(), {
        contentBase: [tempDir, secondaryDir],
        port: 0
      })
      port = started.port
      httpServer = started.server
    })

    after((done) => {
      httpServer.close(done)
    })

    it('serves a file with 200', async () => {
      const res = await request(port, '/hello.txt')
      assert.equal(res.statusCode, 200)
      assert.equal(res.body, 'hello')
    })

    it('serves directory index.html', async () => {
      const res = await request(port, '/subdir/')
      assert.equal(res.statusCode, 200)
      assert.ok(res.body.includes('dir index'))
    })

    it('falls back across multiple contentBase entries', async () => {
      const res = await request(port, '/only-here.txt')
      assert.equal(res.statusCode, 200)
      assert.equal(res.body, 'fallback-content')
    })

    it('does not serve files resolved outside contentBase (POSIX resolve)', async () => {
      const outsideName = 'outside-only.txt'
      const outsideFile = join(dirname(tempDir), outsideName)
      await writeFile(outsideFile, 'outside')
      const escapedPath = resolve(tempDir, '..', outsideName)
      assert.equal(isInsideContentBase(escapedPath, tempDir), false)
      const res = await request(port, '/missing-' + outsideName)
      assert.equal(res.statusCode, 404)
      assertNoAbsolutePath(res.body, tempDir)
      await rm(outsideFile, { force: true })
    })

    it('blocks encoded backslash traversal', async () => {
      const res = await request(port, '/..%5chello.txt')
      assert.ok(res.statusCode === 403 || res.statusCode === 404)
      assertNoAbsolutePath(res.body, tempDir)
    })

    it('blocks uppercase encoded backslash', async () => {
      const res = await request(port, '/..%5Chello.txt')
      assert.ok(res.statusCode === 403 || res.statusCode === 404)
    })

    it('blocks literal backslash in path', async () => {
      const res = await request(port, '/subdir\\..\\hello.txt')
      assert.equal(res.statusCode, 403)
    })

    it('blocks nul byte in path', async () => {
      const res = await request(port, '/hello.txt%00')
      assert.equal(res.statusCode, 403)
    })

    it('404 responses do not contain absolute paths', async () => {
      const res = await request(port, '/missing-file-xyz')
      assert.equal(res.statusCode, 404)
      assertNoAbsolutePath(res.body, tempDir)
    })

    it('custom mime type is applied', async () => {
      await new Promise((done) => httpServer.close(done))
      const started = await startServer(getServe(), {
        contentBase: tempDir,
        mimeTypes: { 'text/x-test-mime': ['xyz'] },
        port: 0
      })
      port = started.port
      httpServer = started.server
      await writeFile(join(tempDir, 'typed.xyz'), 'x')
      const res = await request(port, '/typed.xyz')
      assert.equal(res.statusCode, 200)
      assert.equal(res.headers['content-type'], 'text/x-test-mime')
    })
  })
}

runSuite('dist CJS', () => serveCjs)
runSuite('dist ESM', () => serveEsm)

describe('default host', () => {
  let tempDir
  let httpServer

  before(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'rollup-serve-host-'))
    await writeFile(join(tempDir, 'a.txt'), 'a')
  })

  after(async () => {
    if (httpServer) {
      await new Promise((done) => httpServer.close(done))
    }
    await rm(tempDir, { recursive: true, force: true })
  })

  it('binds to localhost when host is omitted', async () => {
    const started = await startServer(serveEsm, { contentBase: tempDir, port: 0 })
    httpServer = started.server
    const addr = started.address
    assert.ok(addr.address === '127.0.0.1' || addr.address === '::1')
  })
})

describe('historyApiFallback', () => {
  let tempDir
  let port
  let httpServer

  before(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'rollup-serve-fb-'))
    await writeFile(join(tempDir, 'index.html'), 'spa-fallback')
    const started = await startServer(serveEsm, {
      contentBase: tempDir,
      historyApiFallback: true,
      port: 0
    })
    port = started.port
    httpServer = started.server
  })

  after((done) => httpServer.close(done))

  it('returns fallback index for unknown routes', async () => {
    const res = await request(port, '/app/route')
    assert.equal(res.statusCode, 200)
    assert.equal(res.body, 'spa-fallback')
  })
})

describe('path-security', () => {
  it('rejects backslash and nul in decoded paths', () => {
    assert.equal(isRejectedUrlPath('/foo'), false)
    assert.equal(isRejectedUrlPath('/foo\\bar'), true)
    assert.equal(isRejectedUrlPath('/foo\0bar'), true)
  })

  it('detects resolved paths outside contentBase on posix', () => {
    const base = resolve('/tmp/rollup-plugin-serve-base')
    const inside = resolve(base, 'file.txt')
    const outside = resolve(base, '..', 'outside.txt')
    assert.equal(isInsideContentBase(inside, base), true)
    assert.equal(isInsideContentBase(outside, base), false)
  })

  it('contentBase containment uses platform separators (win32 simulation)', () => {
    const base = win32.resolve('C:\\srv\\public')
    const inside = win32.resolve(base, 'index.html')
    const outside = win32.resolve(base, '..', 'secret.txt')
    assert.equal(isInsideContentBase(inside, base), true)
    assert.equal(isInsideContentBase(outside, base), false)
    assert.equal(isInsideContentBase(base, base), true)
  })
})
