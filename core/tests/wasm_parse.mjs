// Parses every line of a JSON array of sentences with the WebAssembly build and prints the results as JSON.
// node wasm_parse.mjs <build-wasm/hisaab.mjs> <sentences.json> <today>
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const [modulePath, sentencesPath, today] = process.argv.slice(2)
const { default: createHisaab } = await import(pathToFileURL(modulePath).href)
const core = await createHisaab()
const parse = core.cwrap('hx_parse', 'string', ['string', 'string'])
const sentences = JSON.parse(readFileSync(sentencesPath, 'utf8'))
const context = JSON.stringify({ today })
const out = sentences.map((s) => JSON.parse(parse(s, context)))
process.stdout.write(JSON.stringify(out))
