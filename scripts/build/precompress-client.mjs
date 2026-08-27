#!/usr/bin/env node

/**
 * Precompress text assets of the built client with Brotli and gzip so the
 * server (or any reverse proxy configured to look for precompressed
 * siblings) can serve them without compressing on the fly.
 *
 * Usage: node scripts/build/precompress-client.mjs [distPath]
 */

import { promises as fs } from 'fs'
import { cpus } from 'os'
import { extname, join } from 'path'
import { promisify } from 'util'
import { brotliCompress, constants as zlibConstants, gzip } from 'zlib'

const brotliCompressAsync = promisify(brotliCompress)
const gzipAsync = promisify(gzip)

const COMPRESSIBLE_EXTENSIONS = new Set([ '.js', '.mjs', '.css', '.html', '.svg', '.json', '.webmanifest', '.xml', '.txt', '.ttf' ])
const MIN_SIZE = 1024 // Compressing tiny files is not worth the fs round trip

const distPath = process.argv[2] || join(process.cwd(), 'client', 'dist')

async function * walk (dir) {
  for (const dirent of await fs.readdir(dir, { withFileTypes: true })) {
    const path = join(dir, dirent.name)

    if (dirent.isDirectory()) yield * walk(path)
    else if (dirent.isFile()) yield path
  }
}

async function compressFile (path) {
  const content = await fs.readFile(path)
  if (content.length < MIN_SIZE) return

  const [ brotli, gzipped ] = await Promise.all([
    brotliCompressAsync(content, {
      params: {
        [zlibConstants.BROTLI_PARAM_QUALITY]: zlibConstants.BROTLI_MAX_QUALITY,
        [zlibConstants.BROTLI_PARAM_SIZE_HINT]: content.length
      }
    }),
    gzipAsync(content, { level: zlibConstants.Z_BEST_COMPRESSION })
  ])

  await Promise.all([
    brotli.length < content.length
      ? fs.writeFile(path + '.br', brotli)
      : Promise.resolve(),

    gzipped.length < content.length
      ? fs.writeFile(path + '.gz', gzipped)
      : Promise.resolve()
  ])
}

async function run () {
  const queue = []
  for await (const path of walk(distPath)) {
    const ext = extname(path)
    if (!COMPRESSIBLE_EXTENSIONS.has(ext)) continue

    queue.push(path)
  }

  const concurrency = Math.max(cpus().length, 2)
  let cursor = 0

  const workers = Array.from({ length: concurrency }, async () => {
    while (cursor < queue.length) {
      const path = queue[cursor++]

      await compressFile(path)
    }
  })

  await Promise.all(workers)

  console.log(`Precompressed ${queue.length} client assets in ${distPath}`)
}

run()
  .catch(err => {
    console.error('Cannot precompress client assets.', err)
    process.exit(1)
  })
