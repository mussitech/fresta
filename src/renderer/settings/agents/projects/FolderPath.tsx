import { FileName } from '../../../FileName.tsx'

interface Props {
  /** As it is shown, `~/…`: the stored path only names the rule. */
  short: string
}

/** A folder path: it wraps where it has to, and nothing is cut. */
export function FolderPath({ short }: Props) {
  return (
    <span className="folder-path">
      <FileName name={short} />
    </span>
  )
}
