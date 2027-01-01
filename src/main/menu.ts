import { Menu, type BrowserWindow, type MenuItemConstructorOptions } from 'electron'
import type { ProfileSummary } from '../shared/profiles.ts'
import type { BrowserCommand, TabState } from '../shared/types.ts'
import { texts } from './language.ts'

const NEW_TAB = 'CmdOrCtrl+T'
const NEW_WINDOW = 'CmdOrCtrl+N'
const NEW_PRIVATE_TAB = 'CmdOrCtrl+Shift+N'

export interface MenuActions {
  run: (command: BrowserCommand) => void
  newWindow: () => void
  closeTab: () => void
  focusAddress: () => void
  showBookmarksBar: boolean
  hasWindow?: boolean
  canReopenTab?: boolean
  profiles?: readonly ProfileSummary[]
  activeProfileId?: string | null
}

const menuSafeLabel = (name: string): string =>
  process.platform === 'darwin' ? name : name.replaceAll('&', '&&')

/** Builds the `Profiles` submenu items: checkbox per profile + separator + Manage Profiles. */
export function buildProfilesSubmenu(
  profiles: readonly ProfileSummary[],
  activeProfileId: string | null,
  manageLabel: string,
  run: (command: BrowserCommand) => void,
): MenuItemConstructorOptions[] {
  const items: MenuItemConstructorOptions[] = profiles.map((profile) => ({
    label: menuSafeLabel(profile.name),
    type: 'checkbox',
    checked: activeProfileId !== null && profile.id === activeProfileId,
    click: () => {
      run({ type: 'switch-profile', profileId: profile.id })
    },
  }))
  if (items.length > 0) items.push({ type: 'separator' })
  items.push({
    label: manageLabel,
    click: () => {
      run({ type: 'open-settings', section: 'profiles' })
    },
  })
  return items
}

/** What the button for a new tab can open. */
export function openTabMenu(
  window: BrowserWindow,
  x: number,
  y: number,
  open: (isPrivate: boolean) => void,
): void {
  const { menu } = texts()
  const item = (label: string, accelerator: string, isPrivate: boolean) => ({
    label,
    accelerator,
    // Only shown here: the menus of the browser already answer to it.
    registerAccelerator: false,
    click: () => {
      open(isPrivate)
    },
  })
  Menu.buildFromTemplate([
    item(menu.newTab, NEW_TAB, false),
    item(menu.newPrivateTab, NEW_PRIVATE_TAB, true),
  ]).popup({ window, x: Math.round(x), y: Math.round(y) })
}

export interface TabContextMenuHandlers {
  onPin: (pinned: boolean) => void
  onMute: (muted: boolean) => void
  onDuplicate: () => void
  onMoveToNewWindow: () => void
  canMoveToNewWindow: boolean
  onClose: () => void
  onCloseOthers: () => void
  hasClosableOthers: boolean
}

/** Context menu for a tab in the tab strip. */
export function openTabContextMenu(
  window: BrowserWindow,
  tab: TabState,
  coords: { x: number; y: number },
  handlers: TabContextMenuHandlers,
): void {
  if (window.isDestroyed()) return
  const [width = 0, height = 0] = window.getContentSize()
  const x = Math.min(Math.max(0, Math.round(coords.x)), Math.max(0, width - 1))
  const y = Math.min(Math.max(0, Math.round(coords.y)), Math.max(0, height - 1))
  const { menu } = texts()
  const isAgent = tab.agentId !== null
  const template: MenuItemConstructorOptions[] = [
    ...(!isAgent
      ? [
          {
            label: tab.pinned ? menu.unpinTab : menu.pinTab,
            click: () => {
              handlers.onPin(!tab.pinned)
            },
          },
        ]
      : []),
    {
      label: tab.muted ? menu.unmuteTab : menu.muteTab,
      click: () => {
        handlers.onMute(!tab.muted)
      },
    },
    {
      label: menu.duplicateTab,
      click: () => {
        handlers.onDuplicate()
      },
    },
    {
      label: menu.moveTabToNewWindow,
      enabled: handlers.canMoveToNewWindow,
      click: () => {
        handlers.onMoveToNewWindow()
      },
    },
    { type: 'separator' },
    {
      label: menu.closeTab,
      click: () => {
        handlers.onClose()
      },
    },
    {
      label: menu.closeOtherTabs,
      enabled: handlers.hasClosableOthers,
      click: () => {
        handlers.onCloseOthers()
      },
    },
  ]
  if (window.isDestroyed()) return
  Menu.buildFromTemplate(template).popup({
    window,
    x,
    y,
  })
}

export interface BookmarkContextMenuHandlers {
  kind: 'bar' | 'link' | 'folder' | 'folder-link'
  onOpenInNewTab?: () => void
  onRenameLink?: () => void
  onMoveToBar?: () => void
  onRenameFolder?: () => void
  onNewFolder?: () => void
  onDelete?: () => void
}

/** Native context menu for bookmarks bar items, folders, folder links, and empty bar space. */
export function openBookmarkContextMenu(
  window: BrowserWindow,
  coords: { x: number; y: number },
  handlers: BookmarkContextMenuHandlers,
): void {
  if (window.isDestroyed() || ![coords.x, coords.y].every(Number.isFinite)) return
  const [width = 0, height = 0] = window.getContentSize()
  const x = Math.min(Math.max(0, Math.round(coords.x)), Math.max(0, width - 1))
  const y = Math.min(Math.max(0, Math.round(coords.y)), Math.max(0, height - 1))
  const { menu } = texts()
  const template: MenuItemConstructorOptions[] = []
  if ((handlers.kind === 'link' || handlers.kind === 'folder-link') && handlers.onOpenInNewTab) {
    const openInNewTab = handlers.onOpenInNewTab
    template.push({
      label: menu.openInNewTab,
      click: () => {
        openInNewTab()
      },
    })
  }
  if ((handlers.kind === 'link' || handlers.kind === 'folder-link') && handlers.onRenameLink) {
    const renameLink = handlers.onRenameLink
    template.push({
      label: menu.renameBookmark,
      click: () => {
        renameLink()
      },
    })
  }
  if (handlers.kind === 'folder-link' && handlers.onMoveToBar) {
    const moveToBar = handlers.onMoveToBar
    template.push({
      label: menu.moveToBookmarksBar,
      click: () => {
        moveToBar()
      },
    })
  }
  if (handlers.kind === 'folder' && handlers.onRenameFolder) {
    const renameFolder = handlers.onRenameFolder
    template.push({
      label: menu.renameFolder,
      click: () => {
        renameFolder()
      },
    })
  }
  if (handlers.kind !== 'folder-link' && handlers.onNewFolder) {
    if (template.length > 0 && handlers.kind === 'link') template.push({ type: 'separator' })
    const newFolder = handlers.onNewFolder
    template.push({
      label: menu.newFolder,
      click: () => {
        newFolder()
      },
    })
  }
  if (handlers.kind !== 'bar' && handlers.onDelete) {
    if (template.length > 0) template.push({ type: 'separator' })
    const remove = handlers.onDelete
    template.push({
      label: handlers.kind === 'folder' ? menu.deleteFolder : menu.deleteBookmark,
      click: () => {
        remove()
      },
    })
  }
  if (template.length === 0 || window.isDestroyed()) return
  Menu.buildFromTemplate(template).popup({ window, x, y })
}

export function installMenu({
  run,
  newWindow,
  closeTab,
  focusAddress,
  showBookmarksBar,
  hasWindow = true,
  canReopenTab = hasWindow,
  profiles = [],
  activeProfileId = null,
}: MenuActions): void {
  const { common, menu, toolbar } = texts()
  const item = (
    label: string,
    accelerator: string,
    click: () => void,
    enabled = true,
  ): MenuItemConstructorOptions => ({
    label,
    accelerator,
    enabled,
    click: () => {
      click()
    },
  })
  const command = (
    label: string,
    accelerator: string,
    value: BrowserCommand,
    enabled = true,
  ): MenuItemConstructorOptions =>
    item(
      label,
      accelerator,
      () => {
        run(value)
      },
      enabled,
    )
  const mac = process.platform === 'darwin'
  const settings = command(menu.settings, 'CmdOrCtrl+,', { type: 'open-settings' })
  const history = command(common.history, mac ? 'Cmd+Y' : 'Ctrl+H', {
    type: 'open-settings',
    section: 'library/history',
  })
  const bookmarks = command(common.bookmarks, mac ? 'Alt+Cmd+B' : 'Ctrl+Shift+O', {
    type: 'open-settings',
    section: 'library/bookmarks',
  })
  const downloads = command(common.downloads, mac ? 'Alt+Cmd+L' : 'Ctrl+J', {
    type: 'open-settings',
    section: 'library/downloads',
  })
  const updates = {
    label: menu.checkUpdates,
    click: () => {
      run({ type: 'open-settings', section: 'about' })
      run({ type: 'check-updates' })
    },
  }
  const appMenu: MenuItemConstructorOptions = {
    role: 'appMenu',
    submenu: [
      { role: 'about', label: menu.about },
      updates,
      settings,
      { type: 'separator' },
      { role: 'hide', label: menu.hide },
      { role: 'hideOthers', label: menu.hideOthers },
      { type: 'separator' },
      { role: 'quit', label: menu.quit },
    ],
  }
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(mac ? [appMenu] : []),
      {
        label: menu.file,
        submenu: [
          command(menu.newTab, NEW_TAB, { type: 'new-tab' }),
          item(menu.newWindow, NEW_WINDOW, newWindow),
          command(menu.newPrivateTab, NEW_PRIVATE_TAB, { type: 'new-tab', isPrivate: true }),
          command(menu.reopenTab, 'CmdOrCtrl+Shift+T', { type: 'reopen-tab' }, canReopenTab),
          item(menu.closeTab, 'CmdOrCtrl+W', closeTab, hasWindow),
          item(menu.openLocation, 'CmdOrCtrl+L', focusAddress, hasWindow),
          { type: 'separator' },
          command(menu.print, 'CmdOrCtrl+P', { type: 'print' }, hasWindow),
          bookmarks,
          history,
          downloads,
          ...(mac ? [] : [settings, updates]),
        ],
      },
      {
        role: 'editMenu',
        label: menu.edit,
        submenu: [
          { role: 'undo', label: menu.undo },
          { role: 'redo', label: menu.redo },
          { type: 'separator' },
          { role: 'cut', label: menu.cut },
          { role: 'copy', label: menu.copy },
          { role: 'paste', label: menu.paste },
          { role: 'pasteAndMatchStyle', label: menu.pastePlain },
          { role: 'selectAll', label: menu.selectAll },
          { type: 'separator' },
          command(menu.find, 'CmdOrCtrl+F', { type: 'find-open' }, hasWindow),
          command(menu.findNext, 'CmdOrCtrl+G', { type: 'find-step', forward: true }, hasWindow),
          command(
            menu.findPrevious,
            'CmdOrCtrl+Shift+G',
            { type: 'find-step', forward: false },
            hasWindow,
          ),
        ],
      },
      {
        label: menu.page,
        submenu: [
          command(toolbar.reload, 'CmdOrCtrl+R', { type: 'reload' }, hasWindow),
          command(
            menu.reloadFresh,
            'CmdOrCtrl+Shift+R',
            { type: 'reload', fresh: true },
            hasWindow,
          ),
          command(toolbar.back, 'CmdOrCtrl+[', { type: 'back' }, hasWindow),
          command(toolbar.forward, 'CmdOrCtrl+]', { type: 'forward' }, hasWindow),
          { type: 'separator' },
          command(menu.bookmarkPage, 'CmdOrCtrl+D', { type: 'open-bookmark-editor' }, hasWindow),
          {
            label: menu.showBookmarksBar,
            type: 'checkbox',
            checked: showBookmarksBar,
            enabled: hasWindow,
            accelerator: 'CmdOrCtrl+Shift+B',
            click: (menuItem) => {
              run({ type: 'set-bookmarks-bar', show: menuItem.checked })
            },
          },
          { type: 'separator' },
          command(menu.zoomIn, 'CmdOrCtrl+=', { type: 'zoom', step: 1 }, hasWindow),
          command(menu.zoomOut, 'CmdOrCtrl+-', { type: 'zoom', step: -1 }, hasWindow),
          command(menu.actualSize, 'CmdOrCtrl+0', { type: 'zoom', step: 0 }, hasWindow),
          { type: 'separator' },
          { role: 'togglefullscreen', label: menu.fullScreen, enabled: hasWindow },
          command(
            menu.devtools,
            mac ? 'Alt+Cmd+I' : 'Ctrl+Shift+I',
            { type: 'devtools' },
            hasWindow,
          ),
        ],
      },
      {
        label: menu.tabs,
        submenu: [
          command(menu.nextTab, 'Ctrl+Tab', { type: 'step-tab', step: 1 }, hasWindow),
          command(menu.previousTab, 'Ctrl+Shift+Tab', { type: 'step-tab', step: -1 }, hasWindow),
          { type: 'separator' },
          ...Array.from({ length: 8 }, (_, place) =>
            command(
              menu.tab(place + 1),
              `CmdOrCtrl+${place + 1}`,
              { type: 'select-place', place },
              hasWindow,
            ),
          ),
          command(menu.lastTab, 'CmdOrCtrl+9', { type: 'select-place', place: -1 }, hasWindow),
        ],
      },
      {
        label: menu.profiles,
        submenu: buildProfilesSubmenu(profiles, activeProfileId, menu.manageProfiles, run),
      },
      {
        role: 'windowMenu',
        label: menu.window,
        submenu: [
          { role: 'minimize', label: menu.minimize },
          { role: 'zoom', label: menu.zoomWindow },
          ...(mac
            ? [{ type: 'separator' } as const, { role: 'front', label: menu.front } as const]
            : [{ role: 'close', label: menu.closeWindow } as const]),
        ],
      },
    ]),
  )
}
