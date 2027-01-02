import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  SETTINGS_MENU,
  settingsGroupOf,
  visibleSettingsSections,
  type SettingsEntry,
  type SettingsGroup,
  type SettingsSection,
} from '../../shared/settings-screens.ts'
import { Glyphs } from '../Glyphs.tsx'
import { BOOKMARK, DOWN, FORWARD, GLOBE, INFO, KEY, ORBIT, SHIELD, USERS } from '../icons.tsx'
import { useText } from '../text.ts'
import { focusTitle } from './focus.ts'
import { useSettingsTitles } from './titles.ts'

const ICONS: Record<SettingsGroup, ReactNode> = {
  agents: ORBIT,
  accounts: KEY,
  library: BOOKMARK,
  profiles: USERS,
  browser: GLOBE,
  privacy: SHIELD,
  about: INFO,
}

export type SettingsCounts = Partial<Record<SettingsGroup | SettingsSection, number>>

function Count({ value }: { value: number | undefined }) {
  return value ? (
    <span className="count">
      <Glyphs text={String(value)} />
    </span>
  ) : null
}

interface ItemProps {
  section: SettingsSection
  current: SettingsSection
  onOpen: (section: SettingsSection) => void
  children: ReactNode
}

function Item({ section, current, onOpen, children }: ItemProps) {
  return (
    <button
      type="button"
      className="menu-row"
      aria-current={section === current ? 'page' : undefined}
      onClick={() => {
        onOpen(section)
        void window.browser.run({ type: 'open-settings', section })
      }}
    >
      {children}
    </button>
  )
}

interface Props {
  current: SettingsSection
  asked: number
  counts: SettingsCounts
}

/** The side menu: groups that fold, each opened and shut by hand for as long as the tab lives. */
export function SettingsMenu({ current, asked, counts }: Props) {
  const { common } = useText()
  const titles = useSettingsTitles()
  const visible = visibleSettingsSections()
  const currentGroup = settingsGroupOf(current)
  const [open, setOpen] = useState<ReadonlySet<SettingsGroup>>(
    () => new Set(currentGroup ? [currentGroup] : []),
  )
  const [seen, setSeen] = useState({ current, asked })
  /** Where there is no room beside the screen, the menu opens over it. */
  const [isShown, setShown] = useState(false)
  // A screen reached from elsewhere, also the one already open, opens the group it is in.
  if (seen.current !== current || seen.asked !== asked) {
    setSeen({ current, asked })
    setShown(false)
    if (currentGroup && !open.has(currentGroup)) setOpen(new Set([...open, currentGroup]))
  }
  const nav = useRef<HTMLElement>(null)
  // A long menu keeps the screen that is open in view.
  const reveal = (): void => {
    nav.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' })
  }
  /** Chosen in the menu that opens over the screen: it shuts, and the focus goes to what opened. */
  const chosen = useRef<SettingsSection | null>(null)
  useEffect(() => {
    reveal()
    if (chosen.current !== current || isShown) return
    chosen.current = null
    focusTitle()
  }, [current, isShown])
  // Open over the screen, a click anywhere else shuts it.
  useEffect(() => {
    if (!isShown) return
    const shut = (event: PointerEvent): void => {
      if (event.target instanceof Node && !nav.current?.contains(event.target)) setShown(false)
    }
    document.addEventListener('pointerdown', shut, true)
    return () => {
      document.removeEventListener('pointerdown', shut, true)
    }
  }, [isShown])
  const choose = (section: SettingsSection): void => {
    if (isShown) chosen.current = section
    setShown(false)
  }
  const toggle = (group: SettingsGroup): void => {
    const next = new Set(open)
    if (!next.delete(group)) next.add(group)
    setOpen(next)
  }

  const entry = ({ group, screens }: SettingsEntry): ReactNode => {
    const icon = <span className="app-icon">{ICONS[group]}</span>
    const name = <span className="menu-name">{titles.groups[group]}</span>
    const [first] = screens
    if (screens.length === 1 && first) {
      return (
        <Item key={group} section={first} current={current} onOpen={choose}>
          {icon}
          {name}
          <Count value={counts[first]} />
        </Item>
      )
    }
    const isOpen = open.has(group)
    const id = `settings-group-${group}`
    return (
      <div key={group} className={isOpen ? 'menu-fold open' : 'menu-fold'}>
        <button
          type="button"
          className="menu-row menu-head"
          aria-expanded={isOpen}
          aria-controls={id}
          data-holds={!isOpen && group === currentGroup ? '' : undefined}
          onClick={() => {
            toggle(group)
          }}
        >
          {icon}
          {name}
          <Count value={counts[group]} />
          <span className="menu-arrow">{FORWARD}</span>
        </button>
        <div
          className="menu-panel"
          id={id}
          onTransitionEnd={(event) => {
            // A group opened to reach the screen is only full height now.
            if (group === currentGroup && event.propertyName === 'grid-template-rows') reveal()
          }}
        >
          <div>
            {screens
              .filter((section) => visible.includes(section))
              .map((section) => (
                <Item key={section} section={section} current={current} onOpen={choose}>
                  <span className="menu-name">{titles.screens[section]}</span>
                  <Count value={counts[section]} />
                </Item>
              ))}
          </div>
        </div>
      </div>
    )
  }

  return (
    <nav
      ref={nav}
      className={isShown ? 'settings-menu shown' : 'settings-menu'}
      aria-label={common.settings}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !isShown) return
        setShown(false)
        event.currentTarget.querySelector<HTMLElement>('.menu-toggle')?.focus()
      }}
    >
      <button
        type="button"
        className="menu-toggle"
        aria-expanded={isShown}
        onClick={() => {
          setShown(!isShown)
        }}
      >
        {currentGroup && <span className="app-icon">{ICONS[currentGroup]}</span>}
        <span className="menu-name">{titles.screens[current]}</span>
        <span className="menu-arrow">{DOWN}</span>
      </button>
      <div className="menu-list">{SETTINGS_MENU.map(entry)}</div>
    </nav>
  )
}
