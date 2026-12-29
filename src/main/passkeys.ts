import type { Session } from 'electron'

const POLICY = 'publickey-credentials-get=(), publickey-credentials-create=()'

/**
 * Passkeys are not supported. Pages already see no `PublicKeyCredential`; this also refuses at once
 * the sites that ask without checking, which would otherwise wait forever.
 */
export function refusePasskeys(session: Session): void {
  session.webRequest.onHeadersReceived(
    { urls: ['http://*/*', 'https://*/*'], types: ['mainFrame', 'subFrame'] },
    ({ responseHeaders = {} }, callback) => {
      const name =
        Object.keys(responseHeaders).find((key) => key.toLowerCase() === 'permissions-policy') ??
        'Permissions-Policy'
      // The last value of a directive wins, so ours goes after the site's own.
      const values = [...(responseHeaders[name] ?? []), POLICY]
      callback({ responseHeaders: { ...responseHeaders, [name]: [values.join(', ')] } })
    },
  )
}
