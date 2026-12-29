import { clipboard, Menu, type MenuItemConstructorOptions, type WebContents } from 'electron'

export function installContextMenu(page: WebContents, openTab: (url: string) => void): void {
  page.on('context-menu', (_event, params) => {
    const separator: MenuItemConstructorOptions = { type: 'separator' }
    const items: MenuItemConstructorOptions[] = []
    if (/^https?:/i.test(params.linkURL)) {
      items.push(
        {
          label: 'Open Link in New Tab',
          click: () => {
            openTab(params.linkURL)
          },
        },
        {
          label: 'Copy Link',
          click: () => {
            void clipboard.writeText(params.linkURL)
          },
        },
        separator,
      )
    }
    if (params.isEditable)
      items.push({ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, separator)
    else if (params.selectionText) items.push({ role: 'copy' }, separator)
    items.push(
      {
        label: 'Back',
        enabled: page.navigationHistory.canGoBack(),
        click: () => {
          page.navigationHistory.goBack()
        },
      },
      {
        label: 'Reload',
        click: () => {
          page.reload()
        },
      },
      separator,
      {
        label: 'Inspect',
        click: () => {
          page.inspectElement(params.x, params.y)
        },
      },
    )
    Menu.buildFromTemplate(items).popup()
  })
}
