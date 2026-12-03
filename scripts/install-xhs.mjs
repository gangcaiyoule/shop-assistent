import { resolve } from 'node:path'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { XHS_ASSET, XHS_SHA256, XHS_VERSION } from '../desktop-dist/xiaohongshu-runtime.mjs'
const target = resolve('resources/xiaohongshu', XHS_VERSION, XHS_ASSET)
let ready = false
try { ready = createHash('sha256').update(await readFile(target)).digest('hex') === XHS_SHA256 } catch { /* Build if absent. */ }
if (ready) console.log(target)
else await import('./build-xhs.mjs')
