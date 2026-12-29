import type { ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App.tsx'
import { AskCard } from './AskCard.tsx'
import { FillList } from './FillList.tsx'
import { FindBar } from './FindBar.tsx'
import { Hud } from './Hud.tsx'
import { Suggestions } from './Suggestions.tsx'
import './style.css'

const root = document.getElementById('root')
if (!root) throw new Error('Missing #root')
/** The views drawn over the page show the same app, each only its own part. */
const OVER_PAGE: Record<string, () => ReactNode> = {
  '#ask': AskCard,
  '#fill': FillList,
  '#find': FindBar,
  '#hud': Hud,
  '#suggestions': Suggestions,
}
const Screen = OVER_PAGE[location.hash] ?? App
document.documentElement.classList.toggle('over-page', Screen !== App)
document.documentElement.classList.toggle('hud', Screen === Hud)
createRoot(root).render(<Screen />)
