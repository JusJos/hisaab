// The portfolio demo build (npm run build:demo): opens with made-up books and no sign-in, reads and answers like the
// real app, and never calls the server. Also opens it the way a visitor does, from the portfolio's Projects window.
// node e2e/demo.mjs <site url, the demo at /fold/> <screenshot dir>
import { chromium } from 'playwright-core'

const [base = 'http://localhost:8092', out = '.'] = process.argv.slice(2)
const chrome = process.env.CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const browser = await chromium.launch({ executablePath: chrome, headless: true })
const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: 'en-IN' })
const logs = []
const api = []
page.on('pageerror', (e) => logs.push(`pageerror: ${e.message}`))
page.on('console', (m) => m.type() === 'error' && logs.push(`console: ${m.text()}`))
page.on('request', (r) => r.url().includes('/api/') && api.push(r.url()))
let failed = 0
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || !detail ? '' : `: ${detail}`}`)
  if (!ok) failed++
}

try {
  await page.goto(`${base}/fold/`)
  await page.locator('.sync').waitFor({ timeout: 15000 })
  check('opens without signing in, marked as a demo', /demo/i.test(await page.locator('.sync').innerText()))
  await page.waitForTimeout(800)
  await page.screenshot({ path: `${out}/demo-01-home.png` })
  const bar = page.getByPlaceholder(/chai 20/)
  await bar.fill('zomato 200 aur swiggy 150')
  await page.waitForTimeout(400)
  await page.screenshot({ path: `${out}/demo-02-preview.png` })
  await page.locator('.preview .primary').click()
  await page.waitForTimeout(600)
  check('a typed list saves both entries', (await page.locator('.main').innerText()).includes('Swiggy'))
  await page.waitForTimeout(4200)
  await bar.fill('Rohan se kitna lena hai')
  await page.waitForTimeout(600)
  const card = await page.locator('.answer').innerText()
  check('Rohan owes ₹2,500', card.includes('₹2,500'), card.slice(0, 120))
  await page.locator('.answer').screenshot({ path: `${out}/demo-03-rohan.png` })
  await bar.fill('food pe kitna gaya is mahine')
  await page.waitForTimeout(600)
  check('a question about Food is answered', /₹[\d,]+/.test(await page.locator('.answer').innerText()))
  await bar.fill('')
  await page.goto(`${base}/fold/#/me`)
  await page.waitForTimeout(800)
  const me = await page.locator('.main').innerText()
  check('no sign out, passkeys or reminders in the demo', !/Sign out|Passkeys|Reminders/i.test(me), me.slice(0, 200))
  check('never calls the server', api.length === 0, api.join(' '))

  // as a visitor: the portfolio, Projects, Live demo
  const desk = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  desk.on('pageerror', (e) => logs.push(`portfolio pageerror: ${e.message}`))
  await desk.goto(`${base}/`)
  await desk.locator('[data-open="projects"]').first().click()
  check('the portfolio shows Fold, the money app', /Fold[\s\S]*money tracker/.test(await desk.locator('body').innerText()))
  await desk.locator('[data-open="fold"]').click()
  const frame = desk.frameLocator('iframe[title="Fold demo"]')
  await frame.locator('.sync').waitFor({ timeout: 15000 })
  check('the portfolio opens the demo in its window', true)
  await desk.waitForTimeout(800)
  await desk.screenshot({ path: `${out}/demo-04-portfolio.png` })
} catch (e) {
  check('ran to the end', false, e.message)
}
check('no page errors', logs.length === 0, logs.join(' | '))
await browser.close()
process.exit(failed ? 1 : 0)
