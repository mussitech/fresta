import {
  clipboard,
  Menu,
  type ContextMenuParams,
  type Event as ElectronEvent,
  type MenuItemConstructorOptions,
  type WebContents,
} from 'electron'
import { texts } from './language.ts'

/** `moving` is said before the person sends the page back or reloads it. */
export function installContextMenu(
  page: WebContents,
  openTab: (url: string) => void,
  moving: () => void,
): () => void {
  const onContextMenu = (_event: ElectronEvent, params: ContextMenuParams): void => {
    const { menu, toolbar } = texts()
    const separator: MenuItemConstructorOptions = { type: 'separator' }
    const items: MenuItemConstructorOptions[] = []
    /** The tab may close while the menu is open: there is then no page to act on. */
    const onLivePage = (act: () => void) => (): void => {
      if (!page.isDestroyed()) act()
    }
    if (/^https?:/i.test(params.linkURL)) {
      items.push(
        {
          label: menu.openLink,
          click: () => {
            openTab(params.linkURL)
          },
        },
        {
          label: menu.copyLink,
          click: () => {
            void clipboard.writeText(params.linkURL)
          },
        },
        separator,
      )
    }
    if (params.isEditable)
      items.push(
        { role: 'cut', label: menu.cut },
        { role: 'copy', label: menu.copy },
        { role: 'paste', label: menu.paste },
        separator,
      )
    else if (params.selectionText) items.push({ role: 'copy', label: menu.copy }, separator)
    items.push(
      {
        label: toolbar.back,
        enabled: page.navigationHistory.canGoBack(),
        click: onLivePage(() => {
          moving()
          page.navigationHistory.goBack()
        }),
      },
      {
        label: toolbar.reload,
        click: onLivePage(() => {
          moving()
          page.reload()
        }),
      },
      separator,
      {
        label: menu.inspect,
        click: onLivePage(() => {
          page.inspectElement(params.x, params.y)
        }),
      },
    )
    Menu.buildFromTemplate(items).popup()
  }
  page.on('context-menu', onContextMenu)
  return () => {
    if (!page.isDestroyed()) page.off('context-menu', onContextMenu)
  }
}
