// Opens the app in headless Chrome at phone size, signs in, adds entries, and saves screenshots.
// node e2e/look.mjs <base url> <screenshot dir>
import { chromium } from 'playwright-core'

const [base = 'http://127.0.0.1:8000', out = '.'] = process.argv.slice(2)
const chrome = process.env.CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const browser = await chromium.launch({ executablePath: chrome, headless: true })
const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: 'en-IN' })
const logs = []
page.on('console', (m) => logs.push(`${m.type()}: ${m.text()}`))
page.on('pageerror', (e) => logs.push(`pageerror: ${e.message}`))
const shot = (name) => page.screenshot({ path: `${out}/${name}.png` })

await page.goto(base)
await page.getByPlaceholder('98765 43210').fill(process.env.PHONE ?? '9000000001')
await shot('01-signin')
await page.getByRole('button', { name: 'Send code' }).click()
const code = await page.locator('.notice strong').textContent()
await page.locator('.code-input').fill(code)
await page.getByPlaceholder(/chai 20/).waitFor()
await shot('02-home-empty')
const bar = page.getByPlaceholder(/chai 20/)
for (const line of (process.env.LINES ?? '250 spent on rapido|received 50 k salary|kal petrol 500 aur chai 20').split('|')) {
  await bar.fill(line)
  await page.waitForTimeout(150)
  await shot('03-preview-' + line.replace(/\W+/g, '-').slice(0, 30))
  await page.locator('.preview .primary').click()
  await page.waitForTimeout(300)
}
await page.waitForTimeout(4500) // the last "Added" toast fades
await shot('04-home')

// questions get an answer card instead of a preview
for (const q of (process.env.QUESTIONS ?? 'is mahine kitna kharcha hua?|who owes me money').split('|').filter(Boolean)) {
  await bar.fill(q)
  await page.waitForTimeout(400)
  await shot('05-ask-' + q.replace(/\W+/g, '-').slice(0, 30))
}
await bar.fill('')

await page.evaluate(() => { location.hash = '#/timeline' })
await page.waitForTimeout(600)
await shot('05-timeline')

// insights: the whole page, then a tapped bar with its tooltip, then the table view
await page.evaluate(() => { location.hash = '#/insights' })
await page.waitForTimeout(800)
await page.screenshot({ path: `${out}/06-insights.png`, fullPage: true })
const hits = page.locator('.chart .hit')
if (await hits.count()) {
  await hits.nth(Number(process.env.TAP ?? 14)).click()
  await page.waitForTimeout(150)
  await shot('07-insights-tip')
}
await page.locator('.section-head .link').first().click()
await page.waitForTimeout(150)
await shot('08-insights-table')
console.log(logs.join('\n'))
await browser.close()
