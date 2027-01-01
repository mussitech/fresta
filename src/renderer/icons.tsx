import type { ReactNode } from 'react'

const icon = (shape: ReactNode) => (
  <svg viewBox="0 0 24 24" className="glyph" aria-hidden="true">
    {shape}
  </svg>
)

export const SEARCH = icon(
  <>
    <circle cx="10.5" cy="10.5" r="6.5" />
    <path d="m15.5 15.5 5 5" />
  </>,
)
export const CODE = icon(<path d="m8 7-5 5 5 5M16 7l5 5-5 5" />)
export const TERMINAL = icon(<path d="m5 7 5 5-5 5M12.5 17H19" />)
export const WINDOW = icon(
  <>
    <rect x="3.5" y="5" width="17" height="14" rx="2.5" />
    <path d="M3.5 9.5h17" />
  </>,
)
export const SCREEN = icon(
  <>
    <rect x="3" y="4.5" width="18" height="12" rx="2.5" />
    <path d="M8.5 20h7M12 16.5V20" />
  </>,
)
export const CHECK = icon(<path d="m5.5 12.5 4 4 9-9" />)
export const SLIDERS = icon(
  <>
    <path d="M3.5 8h8M17 8h3.5M3.5 16H7M12.5 16h8" />
    <circle cx="14.3" cy="8" r="2.7" />
    <circle cx="9.8" cy="16" r="2.7" />
  </>,
)
export const KEY = icon(
  <>
    <circle cx="8" cy="15" r="4.5" />
    <path d="m11.2 11.8 8.3-8.3M16 7l3 3" />
  </>,
)
export const NETWORK = icon(
  <>
    <rect x="9" y="3.5" width="6" height="5" rx="1" />
    <rect x="3.5" y="15.5" width="6" height="5" rx="1" />
    <rect x="14.5" y="15.5" width="6" height="5" rx="1" />
    <path d="M12 8.5V12M6.5 15.5V12h11v3.5" />
  </>,
)
export const ORBIT = icon(
  <>
    <circle cx="12" cy="12" r="8.5" />
    <circle cx="12" cy="12" r="2.5" />
    <circle cx="18" cy="6" r="1.5" />
  </>,
)
export const GLOBE = icon(
  <>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M3.5 12h17M12 3.5c5 5 5 12 0 17M12 3.5c-5 5-5 12 0 17" />
  </>,
)
export const SHIELD = icon(<path d="M12 3.5 5 6v5.5c0 4.3 2.9 7.3 7 9 4.1-1.7 7-4.7 7-9V6z" />)
export const SHIELD_OFF = icon(
  <>
    <path d="M12 3.5 5 6v5.5c0 4.3 2.9 7.3 7 9 4.1-1.7 7-4.7 7-9V6z" />
    <path d="m4.5 19.5 15-15" />
  </>,
)
export const CLOCK = icon(
  <>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 7v5l3.5 2" />
  </>,
)
export const BOOKMARK = icon(
  <path d="M6.5 4.5a1.5 1.5 0 0 1 1.5-1.5h8a1.5 1.5 0 0 1 1.5 1.5v16l-5.5-3.8-5.5 3.8z" />,
)
export const INFO = icon(
  <>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 11v5M12 7.8v.2" />
  </>,
)
export const FILE = icon(
  <path d="M6 5.5a2 2 0 0 1 2-2h5.5L18.5 8.5v10a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2zM13 3.5V9h5.5" />,
)
export const BACK = icon(<path d="m14.5 6-6 6 6 6" />)
export const UP = icon(<path d="m6 14.5 6-6 6 6" />)
export const DOWN = icon(<path d="m6 9.5 6 6 6-6" />)
export const CLOSE = icon(<path d="m7 7 10 10M17 7 7 17" />)
export const PENCIL = icon(<path d="m5 19 .8-3.8L16 5a2 2 0 0 1 3 3L8.8 18.2zM14 7l3 3" />)
export const TRASH = icon(
  <path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l.8 12.5h9.4L17.5 7M10.3 10.5v5.5M13.7 10.5v5.5" />,
)
export const FORWARD = icon(<path d="m9.5 6 6 6-6 6" />)
export const RELOAD = icon(<path d="M18.5 12a6.5 6.5 0 1 1-1.9-4.6L18.5 9.3M18.5 5v4.3h-4.3" />)
export const REOPEN = icon(<path d="M5.5 12a6.5 6.5 0 1 0 1.9-4.6L5.5 9.3M5.5 5v4.3h4.3" />)
export const FULLSCREEN = icon(
  <path d="M4.5 9V5.5A1 1 0 0 1 5.5 4.5H9M15 4.5h3.5a1 1 0 0 1 1 1V9M19.5 15v3.5a1 1 0 0 1-1 1H15M9 19.5H5.5a1 1 0 0 1-1-1V15" />,
)
export const PRINTER = icon(
  <>
    <path d="M7.5 8.5V4.5h9v4M7.5 16H6a2 2 0 0 1-2-2v-3.5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2V14a2 2 0 0 1-2 2h-1.5" />
    <rect x="7.5" y="13.5" width="9" height="6" rx="1" />
  </>,
)
export const POWER = icon(
  <>
    <path d="M12 4.5v7" />
    <path d="M7.8 7.5a6.5 6.5 0 1 0 8.4 0" />
  </>,
)
export const MORE = icon(<path d="M5.5 12h.01M12 12h.01M18.5 12h.01" />)
export const MENU = icon(<path d="M4.5 7h15M4.5 12h15M4.5 17h15" />)
export const MASK = icon(
  <>
    <path d="M3.5 8.2c3-1.4 5.6-1 8.5.6 2.9-1.6 5.5-2 8.5-.6 0 5.4-1.9 8.6-4.9 8.6-1.9 0-2.5-2-3.6-2s-1.7 2-3.6 2c-3 0-4.9-3.2-4.9-8.6z" />
    <path d="M7.4 12h2M14.6 12h2" />
  </>,
)
export const PLUS = icon(<path d="M12 5.5v13M5.5 12h13" />)
export const MINUS = icon(<path d="M5.5 12h13" />)
export const CAMERA = icon(
  <>
    <rect x="3.5" y="6.5" width="11.5" height="11" rx="2.5" />
    <path d="m15 10.5 5.5-3v9l-5.5-3" />
  </>,
)
export const MICROPHONE = icon(
  <>
    <rect x="9" y="3.5" width="6" height="10.5" rx="3" />
    <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v2.5" />
  </>,
)
export const PIN = icon(
  <>
    <path d="M12 20.5c4-4 6.5-7.2 6.5-10.3a6.5 6.5 0 0 0-13 0c0 3.1 2.5 6.3 6.5 10.3z" />
    <circle cx="12" cy="10.2" r="2.3" />
  </>,
)
export const BELL = icon(<path d="M6.5 16.5V11a5.5 5.5 0 0 1 11 0v5.5l1.5 1.5H5zM10.3 20.5h3.4" />)
export const EYE = icon(
  <>
    <path d="M2.8 12C5 8 8.2 6 12 6s7 2 9.2 6c-2.2 4-5.4 6-9.2 6s-7-2-9.2-6z" />
    <circle cx="12" cy="12" r="2.8" />
  </>,
)
export const EYE_OFF = icon(
  <>
    <path d="M2.8 12C5 8 8.2 6 12 6s7 2 9.2 6c-2.2 4-5.4 6-9.2 6s-7-2-9.2-6z" />
    <path d="m4.5 19.5 15-15" />
  </>,
)
export const COPY = icon(
  <>
    <rect x="8.5" y="8.5" width="11" height="12" rx="2" />
    <path d="M15.5 5.5a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2" />
  </>,
)
export const DOWNLOAD = icon(
  <>
    <path d="M12 4.5v10m0 0-4-4m4 4 4-4" />
    <path d="M5 16.5v1a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-1" />
  </>,
)
export const UPLOAD = icon(
  <>
    <path d="M12 14.5v-10m0 0-4 4m4-4 4 4" />
    <path d="M5 16.5v1a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-1" />
  </>,
)
export const FOLDER = icon(
  <path d="M3.5 7.5a2 2 0 0 1 2-2h4.2l1.8 2h7a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" />,
)
export const FOLDER_PLUS = icon(
  <>
    <path d="M3.5 7.5a2 2 0 0 1 2-2h4.2l1.8 2h7a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" />
    <path d="M12 11v5M9.5 13.5h5" />
  </>,
)
export const PAUSE = icon(<path d="M9 6.5v11M15 6.5v11" />)
export const PLAY = icon(<path d="M8.5 6.5 18 12l-9.5 5.5z" />)
export const VOLUME = icon(
  <>
    <path d="M5 9.5h3.5L13 5.5v13l-4.5-4H5z" />
    <path d="M16.2 9.2a4 4 0 0 1 0 5.6M18.8 6.8a7.5 7.5 0 0 1 0 10.4" />
  </>,
)
export const VOLUME_OFF = icon(
  <>
    <path d="M5 9.5h3.5L13 5.5v13l-4.5-4H5z" />
    <path d="m16.5 9.5 5 5M21.5 9.5l-5 5" />
  </>,
)
export const PUZZLE = icon(
  <path d="M9.8 5.5a2.2 2.2 0 1 1 4.4 0H17a1.5 1.5 0 0 1 1.5 1.5v2.8a2.2 2.2 0 1 1 0 4.4V17a1.5 1.5 0 0 1-1.5 1.5h-2.8a2.2 2.2 0 1 0-4.4 0H7A1.5 1.5 0 0 1 5.5 17v-2.8a2.2 2.2 0 1 0 0-4.4V7A1.5 1.5 0 0 1 7 5.5z" />,
)
export const WARN = icon(
  <>
    <path d="M10.44 4.7 3.24 17.2a1.8 1.8 0 0 0 1.56 2.7h14.4a1.8 1.8 0 0 0 1.56-2.7L13.56 4.7a1.8 1.8 0 0 0-3.12 0z" />
    <path d="M12 9.5v4.5M12 17v.2" />
  </>,
)
export const MAIL = icon(
  <>
    <rect x="3.5" y="5.5" width="17" height="13" rx="2.5" />
    <path d="m4.5 7 7.5 5.5L19.5 7" />
  </>,
)
export const USERS = icon(
  <>
    <circle cx="9.5" cy="8.5" r="3.2" />
    <path d="M3.5 19c.4-3.3 2.8-5.2 6-5.2s5.6 1.9 6 5.2" />
    <circle cx="16.5" cy="9.5" r="2.3" />
    <path d="M16.5 14.3c2.2.2 3.7 1.6 4 4.2" />
  </>,
)
export const PHOTO = icon(
  <>
    <path d="M4 8.5A2.5 2.5 0 0 1 6.5 6h1.7l1.2-1.8a1.5 1.5 0 0 1 1.2-.7h2.8a1.5 1.5 0 0 1 1.2.7L15.8 6h1.7A2.5 2.5 0 0 1 20 8.5v8A2.5 2.5 0 0 1 17.5 19h-11A2.5 2.5 0 0 1 4 16.5z" />
    <circle cx="12" cy="12.5" r="3.3" />
  </>,
)
