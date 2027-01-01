import type { ReactNode } from 'react'

/** What a list says when it has nothing to show: what is so, and what to do about it. */
export function Empty({ icon, title, hint }: { icon: ReactNode; title: string; hint: string }) {
  return (
    <div className="card empty">
      {icon}
      <h2>{title}</h2>
      <p>{hint}</p>
    </div>
  )
}
