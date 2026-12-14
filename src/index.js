import { readFile } from 'fs'
import { createServer as createHttpsServer } from 'https'
import { createServer } from 'http'
import { resolve, posix, sep } from 'path'
import { Mime } from 'mime/lite'

import standardTypesImport from 'mime/types/standard.js'
import otherTypesImport from 'mime/types/other.js'

import opener from 'opener'
import { isInsideContentBase, isRejectedUrlPath } from './path-security.js'

let server

function moduleDefault(module) {
  return module && typeof module === 'object' && 'default' in module ? module.default : module
}

/**
 * Serve your rolled up bundle like webpack-dev-server
 * @param {import('..').RollupServeOptions} options
 */
function serve(options = { contentBase: '' }) {
  const mime = new Mime(moduleDefault(standardTypesImport), moduleDefault(otherTypesImport))
  if (Array.isArray(options) || typeof options === 'string') {
    options = { contentBase: options }
  }
  options.contentBase = Array.isArray(options.contentBase) ? options.contentBase : [options.contentBase || '']
  if (options.port == null) {
    options.port = 10001
  }
  if (options.host === undefined) {
    options.host = 'localhost'
  }
  options.headers = options.headers || {}
  options.https = options.https || false
  options.openPage = options.openPage || ''
  options.onListening = options.onListening || function noop() {}

  if (options.mimeTypes) {
    mime.define(options.mimeTypes, true)
  }

  const requestListener = (request, response) => {
    Object.keys(options.headers).forEach((key) => {
      response.setHeader(key, options.headers[key])
    })

    let unsafePath
    try {
      unsafePath = decodeURI(request.url.split('?')[0])
    } catch (e) {
      return forbidden(response)
    }

    if (isRejectedUrlPath(unsafePath)) {
      return forbidden(response)
    }

    const urlPath = posix.normalize(unsafePath)

    readFileFromContentBase(options.contentBase, urlPath, function (error, content, filePath) {
      if (!error) {
        return found(response, mime.getType(filePath), content)
      }
      if (error.code !== 'ENOENT') {
        console.error('rollup-plugin-serve:', filePath, error)
        response.writeHead(500)
        response.end('500 Internal Server Error\n\n(rollup-plugin-serve)', 'utf-8')
        return
      }
      if (options.historyApiFallback) {
        const fallbackPath = typeof options.historyApiFallback === 'string' ? options.historyApiFallback : '/index.html'
        readFileFromContentBase(options.contentBase, fallbackPath, function (error, content, filePath) {
          if (error) {
            notFound(response)
          } else {
            found(response, mime.getType(filePath), content)
          }
        })
      } else {
        notFound(response)
      }
    })
  }

  if (server) {
    server.close()
  } else {
    closeServerOnTermination()
  }

  server = options.https ? createHttpsServer(options.https, requestListener) : createServer(requestListener)
  server.listen(options.port, options.host, () => options.onListening(server))

  const url = (options.https ? 'https' : 'http') + '://' + options.host + ':' + options.port

  server.on('error', (e) => {
    if (e.code === 'EADDRINUSE') {
      console.error(url + ' is in use, either stop the other server or use a different port.')
      process.exit()
    } else {
      throw e
    }
  })

  let first = true

  return {
    name: 'serve',
    generateBundle() {
      if (first) {
        first = false

        if (options.verbose !== false) {
          options.contentBase.forEach((base) => {
            console.log(green(url) + ' -> ' + resolve(base))
          })
        }

        if (options.open) {
          if (/https?:\/\/.+/.test(options.openPage)) {
            opener(options.openPage)
          } else {
            opener(url + options.openPage)
          }
        }
      }
    }
  }
}

function readFileFromContentBase(contentBase, urlPath, callback) {
  const base = resolve(contentBase[0] || '.')
  let filePath = resolve(base, '.' + urlPath)

  if (urlPath.endsWith('/')) {
    filePath = resolve(filePath, 'index.html')
  }

  const outside = !isInsideContentBase(filePath, base)

  const read = outside
    ? (_, cb) => cb(Object.assign(new Error('Path outside of contentBase'), { code: 'ENOENT' }))
    : readFile

  read(filePath, (error, content) => {
    if (error && contentBase.length > 1) {
      readFileFromContentBase(contentBase.slice(1), urlPath, callback)
    } else {
      callback(error, content, filePath)
    }
  })
}

function forbidden(response) {
  response.writeHead(403)
  response.end('403 Forbidden\n\n(rollup-plugin-serve)', 'utf-8')
}

function notFound(response) {
  response.writeHead(404)
  response.end('404 Not Found\n\n(rollup-plugin-serve)', 'utf-8')
}

function found(response, mimeType, content) {
  response.writeHead(200, { 'Content-Type': mimeType || 'text/plain' })
  response.end(content, 'utf-8')
}

function green(text) {
  return '\u001b[1m\u001b[32m' + text + '\u001b[39m\u001b[22m'
}

function closeServerOnTermination() {
  const terminationSignals = ['SIGINT', 'SIGTERM', 'SIGQUIT', 'SIGHUP']
  terminationSignals.forEach((signal) => {
    process.on(signal, () => {
      if (server) {
        server.close()
        process.exit()
      }
    })
  })
}

export default serve
