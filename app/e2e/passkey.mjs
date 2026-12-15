// Free sign-in end to end, in real Chrome with a virtual passkey device: make an account, sign out, sign back in
// with the passkey, lose the phone, get back in with the recovery code, add a passkey on the "new phone" and
// remove the lost one. Saves screenshots along the way.
// node e2e/passkey.mjs <base url> <screenshot dir>     (base must be http://localhost:…: see passkey-device.mjs)
import { chromium } from 'playwright-core'
import { addPasskeyDevice, signUpWithPasskey } from './passkey-device.mjs'

const [base = 'http://localhost:8000', out = '.'] = process.argv.slice(2)
const chrome = process.env.CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const browser = await chromium.launch({ executablePath: chrome, headless: true })
const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: 'en-IN' })
const logs = []
page.on('pageerror', (e) => logs.push(`pageerror: ${e.message}`))
page.on('dialog', (d) => d.accept()) // "Remove the passkey …?" and "Sign out anyway?"
const shot = (name, full = false) => page.screenshot({ path: `${out}/${name}.png`, fullPage: full })
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
  if (!ok) process.exitCode = 1
}
const me = () => page.evaluate(() => fetch('/api/me').then((r) => r.json()))
const goMe = async () => {
  await page.evaluate(() => { location.hash = '#/me' })
  await page.getByRole('heading', { name: 'Sign-in' }).waitFor()
  await page.waitForTimeout(400)
}
const signOut = async () => {
  await goMe()
  await page.getByRole('button', { name: 'Sign out' }).click()
  await page.getByRole('button', { name: 'Sign in with passkey' }).waitFor()
  await page.evaluate(() => { location.hash = '#/home' }) // the app reopens on the last tab; start from Today
}

let phone = await addPasskeyDevice(page)
try {
await page.goto(base)
await page.getByRole('button', { name: 'Sign in with passkey' }).waitFor()
check(await page.getByRole('button', { name: 'Use phone number instead' }).count() === 0, 'no phone option without an SMS sender')
await shot('p1-signin')
await page.getByRole('button', { name: 'हिंदी' }).click()
await shot('p1-signin-hi')
await page.getByRole('button', { name: 'English' }).click()

// 1. a new account: a name, Face ID, and the recovery code
await page.getByRole('button', { name: 'New here? Create account' }).click()
await page.getByLabel('Your name').fill('Meher')
await shot('p2-new-account')
await page.getByRole('button', { name: 'Create account with passkey' }).click()
await page.locator('.keybox').waitFor()
await shot('p3-recovery-code')
const firstCode = await page.locator('.keybox').textContent()
check(/^[2-9A-HJ-NP-Z]{4}(-[2-9A-HJ-NP-Z]{4}){3}$/.test(firstCode), `recovery code looks right (${firstCode.slice(0, 4)}-…)`)
await page.getByRole('button', { name: 'I’ve saved it' }).click()
await page.getByPlaceholder(/chai 20/).waitFor()
const account = await me()
check(account.name === 'Meher' && account.phone === null && account.passkeys === 1, 'signed in: Meher, no phone, 1 passkey')
check((await phone.credentials()).length === 1, 'the phone holds one passkey for the site')

// 2. sign out and back in with the passkey: no name, no number, no code
await signOut()
await page.getByRole('button', { name: 'Sign in with passkey' }).click()
await page.getByPlaceholder(/chai 20/).waitFor()
check((await me()).id === account.id, 'the passkey signs in to the same account')

// 3. the phone is lost: a new phone with no passkeys, and the recovery code
await signOut()
await phone.remove()
phone = await addPasskeyDevice(page)
await page.getByRole('button', { name: 'Lost your phone? Use recovery code' }).click()
await page.getByLabel('Recovery code').fill(firstCode.toLowerCase())
await shot('p4-recover')
await page.getByRole('button', { name: 'Sign in' }).click()
await page.getByText('Your old code is used up').waitFor()
const secondCode = await page.locator('.keybox').textContent()
check(secondCode !== firstCode, 'a used recovery code is replaced by a new one')
await page.getByRole('button', { name: 'Add a passkey to this phone' }).click()
await page.getByText('Passkey added').waitFor()
await shot('p5-recovered')
await page.getByRole('button', { name: 'I’ve saved it' }).click()
await page.getByPlaceholder(/chai 20/).waitFor()
check((await me()).id === account.id, 'the recovery code got back into the same account')

// 4. Me → Sign-in: two passkeys; remove the lost phone's
await goMe()
await page.getByRole('heading', { name: 'Sign-in' }).scrollIntoViewIfNeeded()
await shot('p6-me-two-passkeys')
const rows = page.locator('.entry', { hasText: 'Remove' }).filter({ hasText: /One device only|Synced/ })
check(await rows.count() === 2, 'Me lists both passkeys')
await rows.first().getByRole('button', { name: 'Remove' }).click()
await page.waitForTimeout(400)
check(await rows.count() === 1, 'the lost phone’s passkey is removed')
await shot('p7-me-one-passkey')

// 5. the new phone's passkey signs in; the old recovery code doesn't
await signOut()
await page.getByRole('button', { name: 'Sign in with passkey' }).click()
await page.getByPlaceholder(/chai 20/).waitFor()
check((await me()).id === account.id, 'the new phone’s passkey signs in')
const reuse = await page.evaluate((code) => fetch('/api/auth/recover', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hisaab-Client': 'e2e' }, body: JSON.stringify({ code }) }).then((r) => r.status), firstCode)
check(reuse === 400, 'the first recovery code no longer works')

} catch (e) {
  process.exitCode = 1
  console.log(`FAIL ${e.message.split('\n').slice(0, 4).join(' | ')}`)
  const error = page.locator('.error')
  if (await error.count()) console.log(`     screen says: ${await error.textContent()}`)
  await shot('p-failed')
}
if (logs.length) console.log(logs.join('\n'))
await browser.close()
