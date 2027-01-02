import { FileName } from '../../../FileName.tsx'

/** A whole folder path: it wraps where it has to, and nothing is cut. */
export function FolderPath({ folder }: { folder: string }) {
  return (
    <span className="folder-path">
      <FileName name={folder} />
    </span>
  )
}
