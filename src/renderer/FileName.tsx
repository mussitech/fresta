import { visible } from '../shared/unseen.ts'

/** What lies between dots and slashes, each kept apart so that none moves past another. */
const parts = (text: string) =>
  text
    .split(/([./\\])/)
    .map((part, index) => (index % 2 === 1 ? part : <bdi key={index}>{part}</bdi>))

/**
 * A file or folder name that cannot pass for another: what is unseen is shown, and no part of it
 * moves past another, whatever it is written in. The last extension is apart, so that where a name is
 * cut or runs long it is the rest that gives way.
 */
export function FileName({ name }: { name: string }) {
  const text = visible(name)
  const last = /\.[^./\\]*$/.exec(text)
  const end = last?.index ?? text.length
  return (
    <bdi dir="ltr" className="file-name">
      <span className="file-head">{parts(text.slice(0, end))}</span>
      {last && <span className="file-extension">{parts(last[0])}</span>}
    </bdi>
  )
}
