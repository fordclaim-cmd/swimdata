/**
 * Who each Supabase Auth email goes to, and the link it carries.
 *
 * Kept free of Deno and npm: imports so the app's unit tests can run it. This
 * is where the "Confirm your email" link was wrong, and nothing tested it.
 *
 * Links use token_hash on our own pages rather than Supabase's /verify URL.
 * The page that receives one verifies only when the person clicks a button,
 * so a mail scanner that opens the link (with or without JavaScript) cannot
 * use up the one-time token.
 */

export type AuthEmailPayload = {
  user?: { email?: string; new_email?: string }
  email_data?: {
    token?: string
    token_hash?: string
    token_new?: string
    token_hash_new?: string
    redirect_to?: string
    email_action_type?: string
    site_url?: string
  }
}

export type AuthEmailMessage = {
  recipient: string
  confirmationUrl: string
  token?: string
  /** The account's current address. */
  email: string
  /** For an email change, the address being changed to. */
  newEmail?: string
}

export class AuthEmailPayloadError extends Error {}

/**
 * Types whose link lands on /email-confirmed. Must match
 * src/lib/confirmation-links.ts. "email" is deliberately absent: the hook sends
 * no email of that type, and GoTrue's "email" verify type also accepts
 * magic-link and recovery hashes, so accepting it would let a crafted link
 * sign someone into another account.
 */
export const CONFIRMATION_TYPES: ReadonlySet<string> = new Set(['signup', 'email_change'])

/**
 * The origin of redirect_to, when it is a web origin. Supabase has already
 * checked redirect_to against the redirect allowlist, and using its origin
 * keeps a localhost signup on localhost. Anything else (a capacitor:// URL,
 * whose origin is the string "null", or garbage) falls back to the app URL.
 */
function webOrigin(url: string | undefined): string | null {
  if (!url) return null
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.origin : null
  } catch {
    return null
  }
}

export function authEmailLink(
  emailType: string,
  tokenHash: string | undefined,
  redirectTo: string | undefined,
  appUrl: string,
): string {
  const app = appUrl.replace(/\/+$/, '')
  if (!tokenHash) return `${app}/auth`

  const query = `token_hash=${encodeURIComponent(tokenHash)}&type=${encodeURIComponent(emailType)}`

  // Confirmation links used to be built from redirect_to's path -- "/auth",
  // or the site root when Supabase replaced a non-allowlisted redirect_to --
  // and no page there verified anything, so "Confirm your email" confirmed
  // nothing.
  if (CONFIRMATION_TYPES.has(emailType)) {
    return `${webOrigin(redirectTo) ?? app}/email-confirmed?${query}`
  }

  const path = emailType === 'recovery' ? '/reset-password' : emailType === 'invite' ? '/accept-invite' : '/'
  const appBase = (redirectTo && redirectTo.replace(/\?.*$/, '').replace(/\/$/, '')) || app
  const base = redirectTo && /\/(reset-password|accept-invite)/.test(redirectTo)
    ? redirectTo.replace(/\?.*$/, '')
    : `${appBase.replace(/\/+$/, '')}${path}`
  const next = redirectTo ? `&next=${encodeURIComponent(redirectTo)}` : ''
  return `${base}?${query}${next}`
}

export function buildAuthEmailMessages(payload: AuthEmailPayload, appUrl: string): AuthEmailMessage[] {
  const data = payload.email_data ?? {}
  const emailType = data.email_action_type ?? ''
  const current = payload.user?.email ?? ''
  const redirectTo = data.redirect_to

  if (emailType === 'email_change') {
    const next = payload.user?.new_email ?? ''
    if (!current || !next) {
      throw new AuthEmailPayloadError('Email change payload is missing the current or the new address')
    }
    // Supabase names these the wrong way round for email_change: token and
    // token_hash belong to the NEW address, token_new and token_hash_new to
    // the CURRENT one. The hook used to mail token_hash to the current address
    // and drop token_hash_new, so with Secure email change on (the default) a
    // change could never finish, and with it off the new address was never
    // proven.
    const messages: AuthEmailMessage[] = [
      {
        recipient: next,
        confirmationUrl: authEmailLink(emailType, data.token_hash, redirectTo, appUrl),
        token: data.token,
        email: current,
        newEmail: next,
      },
    ]
    // Present only when Secure email change is on: both addresses must confirm.
    if (data.token_hash_new) {
      messages.push({
        recipient: current,
        confirmationUrl: authEmailLink(emailType, data.token_hash_new, redirectTo, appUrl),
        token: data.token_new,
        email: current,
        newEmail: next,
      })
    }
    return messages
  }

  if (!current) throw new AuthEmailPayloadError('Payload is missing the recipient')
  return [
    {
      recipient: current,
      confirmationUrl: authEmailLink(emailType, data.token_hash, redirectTo, appUrl),
      token: data.token,
      email: current,
      newEmail: payload.user?.new_email,
    },
  ]
}
