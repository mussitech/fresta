import { clipboard, Menu, type MenuItemConstructorOptions, type WebContents } from 'electron'
import { texts } from './language.ts'

export function installContextMenu(page: WebContents, openTab: (url: string) => void): void {
  page.on('context-menu', (_event, params) => {
    const { menu, toolbar } = texts()
    const separator: MenuItemConstructorOptions = { type: 'separator' }
    const items: MenuItemConstructorOptions[] = []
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
        click: () => {
          page.navigationHistory.goBack()
        },
      },
      {
        label: toolbar.reload,
        click: () => {
          page.reload()
        },
      },
      separator,
      {
        label: menu.inspect,
        click: () => {
          page.inspectElement(params.x, params.y)
        },
      },
    )
    Menu.buildFromTemplate(items).popup()
  })
}
