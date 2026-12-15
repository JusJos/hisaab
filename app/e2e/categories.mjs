// Your own categories, end to end in headless Chrome at phone size: make Cigarettes, put Zomato and Swiggy under
// Food, hide Insurance; one long sentence becomes three entries in them; Food's total counts Zomato and Swiggy in
// the answer and in Insights; the picker opens Food to show what is under it. Saves screenshots on the way.
// node e2e/categories.mjs <base url> <screenshot dir>
import { chromium } from 'playwright-core'
import { addPasskeyDevice, signUpWithPasskey } from './passkey-device.mjs'

const [base = 'http://localhost:8000', out = '.'] = process.argv.slice(2)
const chrome = process.env.CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const browser = await chromium.launch({ executablePath: chrome, headless: true })
const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: 'en-IN' })
const logs = []
page.on('console', (m) => m.type() === 'error' && logs.push(`console: ${m.text()}`))
page.on('pageerror', (e) => logs.push(`pageerror: ${e.message}`))
const shot = (name) => page.screenshot({ path: `${out}/cat-${name}.png` })
let failed = 0
function check(name, ok, detail = '') {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || !detail ? '' : `: ${detail}`}`)
  if (!ok) failed++
}

const sheet = page.locator('.sheet')
const field = (label) => sheet.locator('label.field', { hasText: label })

async function newCategory({ name, icon = '', under = '', words = '' }) {
  await sheet.locator('.link', { hasText: 'New category' }).click()
  await field('Name').locator('input').fill(name)
  if (icon) await field('Icon').locator('input').fill(icon)
  if (under) await field('Under').locator('select').selectOption({ label: under })
  if (words) await field('Its words').locator('input').fill(words)
  await sheet.locator('.primary', { hasText: 'Save' }).click()
  await sheet.locator('.seg').waitFor() // back on the list
}

try {
  await addPasskeyDevice(page)
  await page.goto(base)
  await signUpWithPasskey(page, 'Meher')

  // Me › Categories
  await page.evaluate(() => { location.hash = '#/me' })
  await page.locator('button.entry', { hasText: 'of your own' }).click()
  await sheet.locator('.seg').waitFor()
  await newCategory({ name: 'Cigarettes', icon: '🚬', words: 'cigarettes, sutta' })
  await newCategory({ name: 'Zomato', icon: '🛵', under: '🍽️ Food', words: 'zomato' })
  await newCategory({ name: 'Swiggy', under: '🍽️ Food', words: 'swiggy, instamart' })
  await sheet.locator('button.entry', { hasText: 'Insurance' }).click()
  await sheet.locator('label.check input').check()
  await sheet.locator('.primary', { hasText: 'Save' }).click()
  await sheet.locator('.seg').waitFor()
  await shot('01-manager')
  const list = await sheet.locator('.card-list').innerText()
  check('the list shows Zomato and Swiggy under Food', /Food[\s\S]*Swiggy[\s\S]*Zomato[\s\S]*Groceries/.test(list), list.slice(0, 200))
  check('Insurance is marked hidden', /Insurance\s*Hidden/.test(list))
  check('Cigarettes is a main category with its words', list.includes('Cigarettes') && list.includes('cigarettes, sutta'))
  await page.keyboard.press('Escape')

  // one long sentence: three entries, each in its own category
  await page.evaluate(() => { location.hash = '#/home' })
  const bar = page.getByPlaceholder(/chai 20/)
  await bar.fill('aaj zomato pe 450 aur swiggy 300 aur sutta 50')
  await page.waitForTimeout(300)
  await shot('02-preview')
  const preview = await page.locator('.preview').innerText()
  check('the preview has Zomato, Swiggy and Cigarettes', ['Zomato', 'Swiggy', 'Cigarettes'].every((w) => preview.includes(w)), preview)
  await page.locator('.preview .primary').click()
  await page.waitForTimeout(400)

  // a question about Food counts what is under it
  await bar.fill('is mahine food pe kitna gaya')
  await page.waitForTimeout(500)
  await shot('03-answer')
  const answer = await page.locator('.answer').innerText()
  check('Food: ₹750 (Zomato and Swiggy)', answer.includes('₹750'), answer)
  await bar.fill('sutta pe kitna gaya')
  await page.waitForTimeout(400)
  check('Cigarettes: ₹50', (await page.locator('.answer').innerText()).includes('₹50'))
  await bar.fill('')

  // the picker: Food opens to show Zomato and Swiggy
  await bar.fill('chai 20')
  await page.waitForTimeout(300)
  await page.locator('.preview button', { hasText: 'Food' }).first().click()
  await sheet.waitFor()
  await shot('04-picker')
  const grid = await sheet.innerText()
  check('the picker hides Insurance', !grid.includes('Insurance'))
  check('Food shows 2 under it', /Food\s*2 ›/.test(grid), grid.slice(0, 200))
  await sheet.locator('button.cat', { hasText: 'Food' }).click()
  await shot('05-picker-food')
  const inside = await sheet.innerText()
  check('inside Food: Food, Swiggy, Zomato, New in Food', ['Swiggy', 'Zomato', 'New in Food'].every((w) => inside.includes(w)), inside)
  await page.keyboard.press('Escape')
  await bar.fill('')

  // Insights: one Food bar for all three, the split behind it
  await page.evaluate(() => { location.hash = '#/insights' })
  await page.waitForTimeout(800)
  await page.screenshot({ path: `${out}/cat-06-insights.png`, fullPage: true })
  const bars = await page.locator('.hbars').first().innerText()
  check('Insights: Food ₹750 made of Zomato and Swiggy', /Food[\s\S]*Zomato, Swiggy|Food[\s\S]*Swiggy, Zomato/.test(bars) && bars.includes('₹750'), bars)
  await page.locator('.hbars button', { hasText: 'Food' }).first().click()
  await sheet.waitFor()
  await page.waitForTimeout(300)
  await shot('07-insights-food')
  const parts = await sheet.locator('.parts').innerText()
  check('tapping Food shows Zomato ₹450 and Swiggy ₹300', parts.includes('₹450') && parts.includes('₹300'), parts)
} catch (e) {
  failed++
  console.log('FAIL', e.message)
  await shot('error').catch(() => undefined)
}
if (logs.length) console.log(logs.join('\n'))
await browser.close()
console.log(failed ? `${failed} failed` : 'all ok')
process.exit(failed ? 1 : 0)
