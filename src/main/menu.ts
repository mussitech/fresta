import { Menu, type MenuItemConstructorOptions } from 'electron'
import type { BrowserCommand } from '../shared/types.ts'

interface MenuActions {
  run: (command: BrowserCommand) => void
  closeTab: () => void
  focusAddress: () => void
}

export function installMenu({ run, closeTab, focusAddress }: MenuActions): void {
  const item = (label: string, accelerator: string, click: () => void) => ({
    label,
    accelerator,
    click: () => {
      click()
    },
  })
  const command = (label: string, accelerator: string, value: BrowserCommand) =>
    item(label, accelerator, () => {
      run(value)
    })
  const mac = process.platform === 'darwin'
  const settings = command('Settings…', 'CmdOrCtrl+,', { type: 'open-settings' })
  const history = command('History', mac ? 'Cmd+Y' : 'Ctrl+H', {
    type: 'open-settings',
    section: 'history',
  })
  const bookmarks = command('Bookmarks', mac ? 'Alt+Cmd+B' : 'Ctrl+Shift+O', {
    type: 'open-settings',
    section: 'bookmarks',
  })
  const appMenu: MenuItemConstructorOptions = {
    role: 'appMenu',
    submenu: [
      { role: 'about' },
      settings,
      { type: 'separator' },
      { role: 'hide' },
      { role: 'hideOthers' },
      { type: 'separator' },
      { role: 'quit' },
    ],
  }
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(mac ? [appMenu] : []),
      {
        label: 'File',
        submenu: [
          command('New Tab', 'CmdOrCtrl+T', { type: 'new-tab' }),
          command('Reopen Closed Tab', 'CmdOrCtrl+Shift+T', { type: 'reopen-tab' }),
          item('Close Tab', 'CmdOrCtrl+W', closeTab),
          item('Open Location', 'CmdOrCtrl+L', focusAddress),
          { type: 'separator' },
          command('Print…', 'CmdOrCtrl+P', { type: 'print' }),
          bookmarks,
          history,
          ...(mac ? [] : [settings]),
        ],
      },
      {
        role: 'editMenu',
        submenu: [
          { role: 'undo' },
          { role: 'redo' },
          { type: 'separator' },
          { role: 'cut' },
          { role: 'copy' },
          { role: 'paste' },
          { role: 'pasteAndMatchStyle' },
          { role: 'selectAll' },
          { type: 'separator' },
          command('Find in Page…', 'CmdOrCtrl+F', { type: 'find-open' }),
          command('Find Next', 'CmdOrCtrl+G', { type: 'find-step', forward: true }),
          command('Find Previous', 'CmdOrCtrl+Shift+G', { type: 'find-step', forward: false }),
        ],
      },
      {
        label: 'Page',
        submenu: [
          command('Reload', 'CmdOrCtrl+R', { type: 'reload' }),
          command('Reload Without Cache', 'CmdOrCtrl+Shift+R', { type: 'reload', fresh: true }),
          command('Back', 'CmdOrCtrl+[', { type: 'back' }),
          command('Forward', 'CmdOrCtrl+]', { type: 'forward' }),
          { type: 'separator' },
          command('Bookmark This Page', 'CmdOrCtrl+D', { type: 'toggle-bookmark' }),
          { type: 'separator' },
          command('Zoom In', 'CmdOrCtrl+=', { type: 'zoom', step: 1 }),
          command('Zoom Out', 'CmdOrCtrl+-', { type: 'zoom', step: -1 }),
          command('Actual Size', 'CmdOrCtrl+0', { type: 'zoom', step: 0 }),
          { type: 'separator' },
          { role: 'togglefullscreen' },
          command('Developer Tools', mac ? 'Alt+Cmd+I' : 'Ctrl+Shift+I', { type: 'devtools' }),
        ],
      },
      {
        label: 'Tabs',
        submenu: [
          command('Next Tab', 'Ctrl+Tab', { type: 'step-tab', step: 1 }),
          command('Previous Tab', 'Ctrl+Shift+Tab', { type: 'step-tab', step: -1 }),
          { type: 'separator' },
          ...Array.from({ length: 8 }, (_, place) =>
            command(`Tab ${place + 1}`, `CmdOrCtrl+${place + 1}`, { type: 'select-place', place }),
          ),
          command('Last Tab', 'CmdOrCtrl+9', { type: 'select-place', place: -1 }),
        ],
      },
      { role: 'windowMenu' },
    ]),
  )
}
