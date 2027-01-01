import type { OnHeadersReceivedListenerDetails } from 'electron'

const POLICY = 'publickey-credentials-get=(), publickey-credentials-create=()'

/** What of a session is used here. */
interface HeadersSession {
  webRequest: {
    onHeadersReceived(
      filter: { urls: string[] },
      listener: (
        details: Pick<OnHeadersReceivedListenerDetails, 'url' | 'resourceType' | 'responseHeaders'>,
        callback: (response: { responseHeaders?: Record<string, string[]> }) => void,
      ) => void,
    ): void
  }
}

/**
 * A session has one listener for the headers of responses, so it does both things done with them.
 *
 * Passkeys are not supported. Pages already see no `PublicKeyCredential`; this also refuses at once
 * the sites that ask without checking, which would otherwise wait forever.
 *
 * What `isExcepted` says came by a certificate exception is not to be kept: a renderer reuses what
 * it holds in memory, and would show it in a page that came after the exception was taken back.
 *
 * Headers with nothing to change are left as they came.
 */
export function watchResponseHeaders(
  session: HeadersSession,
  isExcepted: (url: string) => boolean,
): void {
  session.webRequest.onHeadersReceived(
    { urls: ['http://*/*', 'https://*/*'] },
    ({ url, resourceType, responseHeaders = {} }, callback) => {
      const isFrame = resourceType === 'mainFrame' || resourceType === 'subFrame'
      const isNotKept = isExcepted(url)
      if (!isFrame && !isNotKept) {
        callback({})
        return
      }
      const headers = { ...responseHeaders }
      const nameOf = (wanted: string): string =>
        Object.keys(headers).find((key) => key.toLowerCase() === wanted.toLowerCase()) ?? wanted
      if (isFrame) {
        const name = nameOf('Permissions-Policy')
        // The last value of a directive wins, so ours goes after the site's own.
        headers[name] = [[...(headers[name] ?? []), POLICY].join(', ')]
      }
      if (isNotKept) headers[nameOf('Cache-Control')] = ['no-store']
      callback({ responseHeaders: headers })
    },
  )
}
