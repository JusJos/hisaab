// A virtual passkey device for headless Chrome (the DevTools Protocol's WebAuthn domain). It answers the page's
// passkey prompts the way Face ID or a fingerprint would, so end-to-end runs need no SMS and no real phone.
// Passkeys only work on https:// or http://localhost, so open the app at http://localhost:8000, not 127.0.0.1.

export async function addPasskeyDevice(page) {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true,
      isUserVerified: true, automaticPresenceSimulation: true },
  })
  return {
    credentials: async () => (await cdp.send('WebAuthn.getCredentials', { authenticatorId })).credentials,
    remove: () => cdp.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId }),
  }
}

/** From the sign-in screen to the home screen with a new passkey account. Returns the recovery code. */
export async function signUpWithPasskey(page, name = 'Meher') {
  await page.getByRole('button', { name: 'New here? Create account' }).click()
  await page.getByLabel('Your name').fill(name)
  await page.getByRole('button', { name: 'Create account with passkey' }).click()
  const code = await page.locator('.keybox').textContent()
  await page.getByRole('button', { name: 'I’ve saved it' }).click()
  await page.getByPlaceholder(/chai 20/).waitFor()
  return code
}
