import { useEffect, useRef, useState } from 'react'
import { useText } from '../../text.ts'
import { useMounted } from '../../useMounted.ts'
import {
  ACCEPTED_AVATAR_MIME_TYPES,
  hasRasterImageSignature,
  MAX_UPLOAD_IMAGE_BYTES,
} from './avatar-file.ts'

/** The form a picture is for. */
export interface AvatarTarget {
  readonly kind: 'create' | 'edit'
  /** Whether that form is still the one on the screen. */
  isActive: () => boolean
  setError: (message: string | null) => void
  /** Takes the cropped picture, when the form is still there. */
  apply: (dataUrl: string) => void
}

export const photoButtonOf = ({ kind }: AvatarTarget): string =>
  `[data-profile-avatar-trigger="${kind}"]`

/** From picking a file to the crop of it, which is one at a time for both forms. */
export function useAvatarPicker(isShown: boolean, isBusy: () => boolean) {
  const { profiles: words } = useText()
  const isShownRef = useRef(isShown)
  isShownRef.current = isShown
  const isMounted = useMounted()
  const inputRef = useRef<HTMLInputElement>(null)
  const targetRef = useRef<AvatarTarget | null>(null)
  const selectSeqRef = useRef(0)
  const [crop, setCrop] = useState<{ target: AvatarTarget; file: File } | null>(null)
  const [sourceUrl, setSourceUrl] = useState<string | null>(null)

  useEffect(() => {
    if (crop === null) {
      setSourceUrl(null)
      return
    }
    const objectUrl = URL.createObjectURL(crop.file)
    setSourceUrl(objectUrl)
    return () => {
      URL.revokeObjectURL(objectUrl)
    }
  }, [crop])

  // A crop is a modal of its own: left open behind another screen, it would hold that one still.
  useEffect(() => {
    if (isShown) return
    selectSeqRef.current += 1
    setCrop(null)
  }, [isShown])

  /** A file still being read is no longer wanted. */
  const forget = (): void => {
    selectSeqRef.current += 1
  }

  /** Closes the crop, or only the one of a form of this kind. */
  const drop = (kind?: AvatarTarget['kind']): void => {
    setCrop((prev) => (kind === undefined || prev?.target.kind === kind ? null : prev))
  }

  const open = (target: AvatarTarget): void => {
    if (isBusy()) return
    targetRef.current = target
    const input = inputRef.current
    if (!input) return
    input.value = ''
    input.click()
  }

  const take = (target: AvatarTarget, file: File): void => {
    const seq = ++selectSeqRef.current
    if (!target.isActive()) return
    target.setError(null)
    if (file.size === 0) {
      target.setError(words.invalidImage)
      return
    }
    if (file.size > MAX_UPLOAD_IMAGE_BYTES) {
      target.setError(words.imageTooLarge)
      return
    }
    if (file.type !== '' && !ACCEPTED_AVATAR_MIME_TYPES.has(file.type)) {
      target.setError(words.invalidImage)
      return
    }
    void hasRasterImageSignature(file).then((valid) => {
      if (!isMounted.current || selectSeqRef.current !== seq || !target.isActive()) return
      // Picked or read after the person went to another screen: no crop opens behind it.
      if (!isShownRef.current) return
      if (!valid) {
        target.setError(words.invalidImage)
        return
      }
      setCrop({ target, file })
    })
  }

  /** What came from the file input, for the form that opened it; `unasked` when none did. */
  const takePicked = (file: File, unasked: AvatarTarget): void => {
    take(targetRef.current ?? unasked, file)
  }

  return { inputRef, crop, sourceUrl, forget, drop, open, take, takePicked }
}

export type AvatarPicker = ReturnType<typeof useAvatarPicker>
