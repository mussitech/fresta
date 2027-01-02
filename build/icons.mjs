// Makes the Windows and Linux icons from their drawings: npx electron build/icons.mjs
// Needs ImageMagick 7, only to put the sizes together in one .ico.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app, BrowserWindow } from 'electron'

const folder = import.meta.dirname
const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256]
// Linux looks an icon up only in the sizes that the hicolor theme lists.
const LINUX_SIZES = [16, 22, 24, 32, 48, 64, 96, 128, 256, 512]

async function draw(page, drawing, size) {
  const svg = readFileSync(join(folder, drawing)).toString('base64')
  const url = await page.executeJavaScript(`(async () => {
    const image = new Image()
    image.src = 'data:image/svg+xml;base64,${svg}'
    await image.decode()
    const canvas = Object.assign(document.createElement('canvas'), { width: ${size}, height: ${size} })
    canvas.getContext('2d').drawImage(image, 0, 0, ${size}, ${size})
    return canvas.toDataURL()
  })()`)
  return Buffer.from(url.split(',')[1], 'base64')
}

const drawingFor = (size) => (size <= 32 ? 'icon-small.svg' : 'icon-full.svg')

async function make() {
  app.dock?.hide()
  const page = new BrowserWindow({ show: false }).webContents
  await page.loadURL('data:text/html,')
  const linux = join(folder, 'linux', 'icons')
  mkdirSync(linux, { recursive: true })
  for (const size of LINUX_SIZES) {
    const icon = await draw(page, drawingFor(size), size)
    writeFileSync(join(linux, `${size}x${size}.png`), icon)
  }
  const work = mkdtempSync(join(tmpdir(), 'fresta-icons-'))
  const files = []
  for (const size of ICO_SIZES) {
    const file = join(work, `${size}.png`)
    writeFileSync(file, await draw(page, drawingFor(size), size))
    files.push(file)
  }
  execFileSync('magick', [...files, join(folder, 'icon.ico')])
  rmSync(work, { recursive: true })
}

// Not awaited here: Electron is only ready after this file has run.
void app
  .whenReady()
  .then(make)
  .finally(() => {
    app.quit()
  })
