// Parser speed in the WebAssembly build (what the phone runs): node bench_wasm.mjs <build-wasm/hisaab.mjs>
import { pathToFileURL } from 'node:url'

const { default: createHisaab } = await import(pathToFileURL(process.argv[2]).href)
const core = await createHisaab()
const parse = core.cwrap('hx_parse', 'string', ['string', 'string'])
const sentences = ['250 spent on rapido', 'chai ke 210', 'salary 50k aayi', 'kal petrol 500 aur chai 20', 'Rohan ko 4000 dene hain 20 ko',
  'dhai sau ka petrol', 'hdfc card ka 30k bill 5 ko', 'is mahine food pe kitna gaya?', 'रैपिडो 250', 'saade teen hazaar ka phone recharge']
const context = JSON.stringify({ today: '2026-12-15', people: ['Rohan', 'Meher'], cards: [{ id: '11111111-1111-4111-8111-111111111111', name: 'Nimbus Card', aliases: ['nimbus'] }] })
for (let i = 0; i < 2000; i++) parse(sentences[i % sentences.length], context) // warm up
const n = 50_000
const start = performance.now()
for (let i = 0; i < n; i++) parse(sentences[i % sentences.length], context)
const us = ((performance.now() - start) * 1000) / n
console.log(`wasm: ${us.toFixed(1)} us per sentence (including the JSON in and out), ${sentences.length} sentences x ${n / sentences.length}`)
