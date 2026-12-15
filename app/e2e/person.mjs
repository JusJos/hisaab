// "How much do I owe Rohan": a few loans both ways, then the question, in headless Chrome at phone size. The answer
// is the person card (balance, what went each way, next plan, last change, balance over time, every change);
// "who owes me" opens the same card when a name is tapped. Saves screenshots.
// node e2e/person.mjs <base url> <screenshot dir>
import { chromium } from 'playwright-core'
import { addPasskeyDevice, signUpWithPasskey } from './passkey-device.mjs'

const [base = 'http://localhost:8000', out = '.'] = process.argv.slice(2)
const chrome = process.env.CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const browser = await chromium.launch({ executablePath: chrome, headless: true })
const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: 'en-IN' })
const logs = []
page.on('pageerror', (e) => logs.push(`pageerror: ${e.message}`))
page.on('console', (m) => m.type() === 'error' && logs.push(`console: ${m.text()}`))
let failed = 0
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || !detail ? '' : `: ${detail}`}`)
  if (!ok) failed++
}

try {
  await addPasskeyDevice(page)
  await page.goto(base)
  await signUpWithPasskey(page, 'Meher')
  const bar = page.getByPlaceholder(/chai 20/)
  for (const line of ['1 dec ko Rohan ko 2000 udhaar diye', '5 dec ko Rohan ne 500 wapas kiye', '8 dec ko Rohan se 3000 udhaar liye',
    '12 dec ko Rohan ko 1000 lautaye', 'Rohan ko 1000 dene hain 20 dec ko']) {
    await bar.fill(line)
    await page.waitForTimeout(200)
    await page.locator('.preview .primary').click()
    await page.waitForTimeout(300)
  }
  await page.waitForTimeout(4200) // the toast fades

  await bar.fill('Rohan ka kitna dena hai')
  await page.waitForTimeout(600)
  await page.locator('.answer').screenshot({ path: `${out}/person-01-card.png` })
  const card = await page.locator('.answer').innerText()
  check('you owe Rohan ₹500', /₹500\s*You owe Rohan/.test(card), card.slice(0, 120))
  check('gave ₹3,000 and got ₹3,500', card.includes('₹3,000') && card.includes('₹3,500'))
  check('next: ₹1,000 to pay', /₹1,000\s*to pay/.test(card))
  check('last: paid back ₹1,000', /You paid back · 12 Dec/.test(card))
  check('the balance chart is drawn', (await page.locator('.answer .chart .dot').count()) === 4)
  await page.locator('.answer .chart .hit').nth(2).click()
  await page.waitForTimeout(150)
  const tip = await page.locator('.answer .tip').innerText()
  check('tapping a dot says what changed', tip.includes('You borrowed') && tip.includes('1,500'), tip)
  await page.locator('.answer').screenshot({ path: `${out}/person-02-tip.png` })

  await bar.fill('who owes me money')
  await page.waitForTimeout(500)
  await page.locator('.answer .row-btn', { hasText: 'Rohan' }).click()
  await page.locator('.sheet .person').waitFor()
  check('a name in "who owes me" opens the same card', (await page.locator('.sheet').innerText()).includes('You owe Rohan'))
  await page.waitForTimeout(600) // the sheet slides up
  await page.screenshot({ path: `${out}/person-03-sheet.png` })
} catch (e) {
  failed++
  console.log('FAIL', e.message)
  await page.screenshot({ path: `${out}/person-error.png` }).catch(() => undefined)
}
if (logs.length) console.log(logs.join('\n'))
await browser.close()
console.log(failed ? `${failed} failed` : 'all ok')
process.exit(failed ? 1 : 0)
