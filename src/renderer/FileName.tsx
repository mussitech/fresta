import { visible } from '../shared/unseen.ts'

/**
 * A file or folder name that cannot pass for another: what is unseen is shown, and no part of it
 * between dots and slashes moves past another, whatever it is written in.
 */
export function FileName({ name }: { name: string }) {
  return (
    <bdi dir="ltr" className="file-name">
      {visible(name)
        .split(/([./\\])/)
        .map((part, index) => (index % 2 === 1 ? part : <bdi key={index}>{part}</bdi>))}
    </bdi>
  )
}
