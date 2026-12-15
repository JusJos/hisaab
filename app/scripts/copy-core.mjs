// Copies the WebAssembly build of the C++ core into the app (core/build-wasm → src/core/wasm).
// Build it first: see core/README.md. The copies are committed, so the app builds without Emscripten.
import { copyFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const from = fileURLToPath(new URL('../../core/build-wasm/', import.meta.url))
const to = fileURLToPath(new URL('../src/core/wasm/', import.meta.url))
for (const f of ['hisaab.mjs', 'hisaab.wasm']) {
  if (!existsSync(from + f)) throw new Error(`missing ${from + f}: build the core for WebAssembly first`)
  copyFileSync(from + f, to + f)
  console.log('copied', f)
}
