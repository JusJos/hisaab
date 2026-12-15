/* The server API. The session is an httpOnly cookie the page can't read; every call carries X-Hisaab-Client,
 * which the server requires on cookie writes (a cross-site form can't add it). */

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly retryAfter?: number) {
    super(message)
  }
}

/** The network is down or the server unreachable: not the user's fault, try again later. */
export class Offline extends Error {}

export type Fetch = typeof fetch

export class Api {
  constructor(private readonly base = '', private readonly fetchFn: Fetch = (...a) => fetch(...a),
    private readonly headers: Record<string, string> = {}) {}

  async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response
    try {
      res = await this.fetchFn(this.base + path, {
        method,
        credentials: 'same-origin',
        headers: { 'X-Hisaab-Client': 'app', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...this.headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
    } catch {
      throw new Offline('offline')
    }
    if (res.status === 204) return undefined as T
    let data: { error?: string; message?: string } = {}
    try {
      data = await res.json()
    } catch {
      if (res.ok) return undefined as T
    }
    if (!res.ok) {
      if (res.status >= 502 && res.status <= 504) throw new Offline('server unreachable')
      throw new ApiError(res.status, data.error ?? 'error', data.message ?? 'Something went wrong',
        Number(res.headers.get('retry-after')) || undefined)
    }
    return data as T
  }

  get = <T>(path: string) => this.call<T>('GET', path)
  post = <T>(path: string, body?: unknown) => this.call<T>('POST', path, body ?? {})
  patch = <T>(path: string, body: unknown) => this.call<T>('PATCH', path, body)
  put = <T>(path: string, body: unknown) => this.call<T>('PUT', path, body)
  del = <T>(path: string) => this.call<T>('DELETE', path)
}

export interface Me {
  id: string
  phone: string | null // null: signed up with a passkey
  name: string
  passkeys: number
  has_recovery_code: boolean
  lang: 'en' | 'hi'
  device_id: string
  devices: { id: string; name: string; this: boolean; last_seen: string }[]
}

export const api = new Api()
