/** The time of day, as this computer writes it. */
export const TIME = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' })

/** Short date and time of day for timestamps from earlier days in the current year. */
export const DATE_TIME = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
})

/** Full date (including year) and time of day for tooltips and prior-year timestamps. */
export const FULL_DATE_TIME = new Intl.DateTimeFormat(undefined, {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
})

interface LocaleFormats {
  time: Intl.DateTimeFormat
  dateTime: Intl.DateTimeFormat
  fullDateTime: Intl.DateTimeFormat
}

const LOCALE_FORMATS = new Map<string, LocaleFormats>()

function formatsFor(locale: string): LocaleFormats {
  const cached = LOCALE_FORMATS.get(locale)
  if (cached !== undefined) return cached
  const created: LocaleFormats = {
    time: new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }),
    dateTime: new Intl.DateTimeFormat(locale, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }),
    fullDateTime: new Intl.DateTimeFormat(locale, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }),
  }
  LOCALE_FORMATS.set(locale, created)
  return created
}

function isSameLocalDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  )
}

/** Compact reference timestamp: `HH:MM` when from today, otherwise short date + time. */
export function formatCompactTime(
  timestamp: number,
  now: number = Date.now(),
  locale?: string,
): string {
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) return ''
  const reference = new Date(now)
  const custom = locale !== undefined && locale !== '' ? formatsFor(locale) : undefined
  if (isSameLocalDay(date, reference)) {
    return (custom?.time ?? TIME).format(date)
  }
  const includeYear = date.getFullYear() !== reference.getFullYear()
  return includeYear
    ? (custom?.fullDateTime ?? FULL_DATE_TIME).format(date)
    : (custom?.dateTime ?? DATE_TIME).format(date)
}

/** Full date and time label for `<time title={...}>` hover tooltips. */
export function formatFullDateTime(timestamp: number, locale?: string): string {
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) return ''
  const custom = locale !== undefined && locale !== '' ? formatsFor(locale) : undefined
  return (custom?.fullDateTime ?? FULL_DATE_TIME).format(date)
}
