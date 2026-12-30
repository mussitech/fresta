/** Who answers for this copy of the browser. Whoever publishes their own puts theirs here. */
export const SUPPORT_EMAIL = 'fresta@mussi.tech'

/** Windows cuts, or refuses, an email address with its text beyond some 2000 characters. */
const LONGEST = 1000

/** What may leave the computer about an error: no address of a page, no folder of the person. */
export function cleanReport(error: string, home: string): string {
  return error
    .replaceAll(home, '~')
    .replaceAll(home.replaceAll('\\', '/'), '~')
    .replace(/\b(?!file:)[a-z][a-z0-9+.-]*:\/\/[^\s'")]+/gi, '<address>')
    .replace(/[^\s@<>()"',;:]+@[^\s@<>()"',;:]+\.[a-z]{2,}/gi, '<email>')
    .slice(0, LONGEST)
}

/** An email for the person to read, change and send with their own program. */
export const emailTo = (subject: string, body: string): string =>
  `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`
