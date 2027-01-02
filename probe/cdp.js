// Runs one expression in the first page of the debugging port that matches: `node cdp.js <ui|url part> <js>`.
const [where, expression, click] = process.argv.slice(2)
async function main() {
  const targets = await (await fetch('http://127.0.0.1:9222/json/list')).json()
  for (const target of targets) {
    if (where !== 'ui' && !target.url.includes(where)) continue
    const socket = new WebSocket(target.webSocketDebuggerUrl)
    await new Promise((ok, no) => { socket.onopen = ok; socket.onerror = no })
    let id = 0
    const call = (method, params) => new Promise((ok) => {
      const mine = ++id
      socket.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id === mine) ok(m.result) })
      socket.send(JSON.stringify({ id: mine, method, params }))
      setTimeout(() => ok(undefined), 5000)
    })
    const run = async (text) => (await call('Runtime.evaluate', { expression: text, awaitPromise: true, returnByValue: true, userGesture: true }))?.result?.value
    if (where === 'ui' && (await run('typeof window.browser?.getState')) !== 'function') { socket.close(); continue }
    if (expression === 'click') {
      for (const type of ['mousePressed', 'mouseReleased']) await call('Input.dispatchMouseEvent', { type, x: 20, y: 15, button: 'left', clickCount: 1 })
    } else console.log(JSON.stringify(await run(expression)) ?? '')
    process.exit(0)
  }
  process.exit(2)
}
main().catch(() => process.exit(2))
