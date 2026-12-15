// The Siri flow end to end: sign in, make a key in Me → Set up Siri, then do what the iPhone Shortcut does
// (POST /api/quick with the key) and check the entry reaches the app by sync.
// node e2e/siri.mjs <base url> <screenshot dir>
import { chromium } from 'playwright-core'

const [base = 'http://127.0.0.1:8000', out = '.'] = process.argv.slice(2)
const chrome = process.env.CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const browser = await chromium.launch({ executablePath: chrome, headless: true })
const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: 'en-IN' })
const logs = []
page.on('pageerror', (e) => logs.push(`pageerror: ${e.message}`))
const shot = (name) => page.screenshot({ path: `${out}/${name}.png` })

await page.goto(base)
await page.getByPlaceholder('98765 43210').fill(process.env.PHONE ?? '9000000071')
await page.getByRole('button', { name: 'Send code' }).click()
await page.locator('.code-input').fill(await page.locator('.notice strong').textContent())
await page.getByPlaceholder(/chai 20/).waitFor()

await page.evaluate(() => { location.hash = '#/me' })
await page.getByRole('button', { name: 'Set up Siri' }).click()
await page.locator('.keybox').nth(1).waitFor()
await page.waitForTimeout(500) // the sheet's rise animation
await shot('s1-siri-steps')
const auth = await page.locator('.keybox').nth(1).textContent()
const url = await page.locator('.keybox').first().textContent()

const quick = async (text, key) => {
  const r = await fetch(url, { method: 'POST', headers: { Authorization: auth, 'Content-Type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}) }, body: JSON.stringify({ text }) })
  return [r.status, (await r.json()).say]
}
for (const [text, key] of [['250 spent on rapido', 'run-1'], ['250 spent on rapido', 'run-1'], ['petrol bharwaya', ''], ['Rohan ko 4000 dene hain 20 dec ko', 'run-2'], ['is mahine kitna kharcha hua', '']]) {
  console.log(text, '→', ...(await quick(text, key)))
}

await page.getByRole('button', { name: 'Done' }).click()
await page.waitForTimeout(300)
await shot('s2-me-keys')
await page.evaluate(() => { location.hash = '#/home' })
await page.evaluate(() => window.dispatchEvent(new Event('online'))) // the app syncs on focus/online; nudge it
await page.waitForTimeout(2500)
await shot('s3-home-after-siri')
console.log(logs.join('\n'))
await browser.close()
