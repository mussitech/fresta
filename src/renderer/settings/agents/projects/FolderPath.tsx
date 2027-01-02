import { visible } from '../../../../shared/unseen.ts'
import { FileName } from '../../../FileName.tsx'

interface Props {
  /** The whole path, for who wants it. */
  folder: string
  /** The same as it is shown: `~/…`. */
  short: string
}

/** A folder path: it wraps where it has to, and nothing is cut. */
export function FolderPath({ folder, short }: Props) {
  return (
    <span className="folder-path" title={visible(folder)}>
      <FileName name={short} />
    </span>
  )
}
