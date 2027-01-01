import { useEffect, useId, useRef, useState } from 'react'
import {
  isSafeProfileAvatarDataUrl,
  MAX_PROFILE_AVATAR_DIMENSION,
  type ProfileColor,
} from '../../../shared/profiles.ts'
import { CLOSE, MINUS, PLUS, UPLOAD } from '../../icons.tsx'
import { profileColorStyle } from '../../ProfileAvatar.tsx'
import { useText } from '../../text.ts'

interface Props {
  /** Behind a browser tab: it waits there with its zoom and place. */
  isHidden: boolean
  sourceUrl: string
  color: ProfileColor
  onChangePhoto: () => void
  onCancel: () => void
  onApply: (dataUrl: string) => void
}

interface CropTransform {
  readonly zoom: number
  readonly offsetX: number
  readonly offsetY: number
}

interface NaturalSize {
  readonly width: number
  readonly height: number
}

const STAGE_SIZE = 240
const CROP_DIAMETER = 216
const CROP_RADIUS = CROP_DIAMETER / 2
const STAGE_CENTER = STAGE_SIZE / 2
const MIN_ZOOM = 1
const MAX_ZOOM = 3
const ZOOM_BUTTON_STEP = 0.2
const OUTPUT_SIZE = MAX_PROFILE_AVATAR_DIMENSION
const PREVIEW_LARGE_SIZE = 40
const PREVIEW_SMALL_SIZE = 20

const INITIAL_TRANSFORM: CropTransform = { zoom: MIN_ZOOM, offsetX: 0, offsetY: 0 }

function clampTransform(transform: CropTransform, natural: NaturalSize): CropTransform {
  if (
    !Number.isFinite(natural.width) ||
    !Number.isFinite(natural.height) ||
    natural.width <= 0 ||
    natural.height <= 0
  ) {
    return INITIAL_TRANSFORM
  }
  const rawZoom = Number.isFinite(transform.zoom) && transform.zoom > 0 ? transform.zoom : MIN_ZOOM
  const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, rawZoom))
  const baseScale = CROP_DIAMETER / Math.min(natural.width, natural.height)
  const displayW = natural.width * baseScale * zoom
  const displayH = natural.height * baseScale * zoom
  const maxOffsetX = Math.max(0, (displayW - CROP_DIAMETER) / 2)
  const maxOffsetY = Math.max(0, (displayH - CROP_DIAMETER) / 2)
  const rawOffsetX = Number.isFinite(transform.offsetX) ? transform.offsetX : 0
  const rawOffsetY = Number.isFinite(transform.offsetY) ? transform.offsetY : 0
  return {
    zoom,
    offsetX: Math.min(maxOffsetX, Math.max(-maxOffsetX, rawOffsetX)),
    offsetY: Math.min(maxOffsetY, Math.max(-maxOffsetY, rawOffsetY)),
  }
}

function zoomTransform(prev: CropTransform, targetZoom: number, size: NaturalSize): CropTransform {
  if (!Number.isFinite(targetZoom) || targetZoom <= 0) return prev
  const prevZoom = Number.isFinite(prev.zoom) && prev.zoom > 0 ? prev.zoom : MIN_ZOOM
  const clampedZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, targetZoom))
  if (Math.abs(clampedZoom - prevZoom) < 0.0005) return prev
  const ratio = clampedZoom / prevZoom
  return clampTransform(
    {
      zoom: clampedZoom,
      offsetX: prev.offsetX * ratio,
      offsetY: prev.offsetY * ratio,
    },
    size,
  )
}

/** Modal circular crop organizer exporting a 160x160 PNG data URL for a profile avatar. */
export function ProfileAvatarCropper({
  isHidden,
  sourceUrl,
  color,
  onChangePhoto,
  onCancel,
  onApply,
}: Props) {
  const { common, profiles: words } = useText()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const imageRef = useRef<HTMLImageElement>(null)
  const naturalRef = useRef<NaturalSize | null>(null)
  const pointerDownOnBackdropRef = useRef(false)
  const dragRef = useRef<{
    pointerId: number
    startX: number
    startY: number
    startOffsetX: number
    startOffsetY: number
  } | null>(null)

  const titleId = useId()
  const hintId = useId()
  const maskId = useId()

  const [natural, setNatural] = useState<NaturalSize | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [exportError, setExportError] = useState<string | null>(null)
  const [transform, setTransform] = useState<CropTransform>(INITIAL_TRANSFORM)
  const [dragging, setDragging] = useState(false)

  naturalRef.current = natural

  // A modal nobody sees would still hold the rest still: it is shut while hidden, as it was left.
  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog || typeof dialog.showModal !== 'function') return
    if (isHidden) dialog.close()
    else if (!dialog.open) dialog.showModal()
  }, [isHidden])

  useEffect(() => {
    setNatural(null)
    setLoadError(false)
    setExportError(null)
    setTransform(INITIAL_TRANSFORM)
    setDragging(false)
    dragRef.current = null
  }, [sourceUrl])

  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    const onWheel = (event: WheelEvent): void => {
      const size = naturalRef.current
      if (size === null) return
      event.preventDefault()
      const factor = Math.exp(-event.deltaY * 0.0025)
      if (!Number.isFinite(factor) || factor <= 0) return
      setTransform((prev) => zoomTransform(prev, prev.zoom * factor, size))
    }
    stage.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      stage.removeEventListener('wheel', onWheel)
    }
  }, [])

  const applyZoom = (nextZoom: number): void => {
    if (natural === null || !Number.isFinite(nextZoom) || nextZoom <= 0) return
    setTransform((prev) => zoomTransform(prev, nextZoom, natural))
  }

  const stepZoom = (delta: number): void => {
    if (natural === null || !Number.isFinite(delta)) return
    setTransform((prev) => zoomTransform(prev, prev.zoom + delta, natural))
  }

  const resetTransform = (): void => {
    setTransform(INITIAL_TRANSFORM)
  }

  const isResetDisabled =
    Math.abs(transform.zoom - MIN_ZOOM) < 0.001 &&
    Math.abs(transform.offsetX) < 0.5 &&
    Math.abs(transform.offsetY) < 0.5

  const metrics = (() => {
    if (natural === null) return null
    const baseScale = CROP_DIAMETER / Math.min(natural.width, natural.height)
    const totalScale = baseScale * transform.zoom
    const displayW = natural.width * totalScale
    const displayH = natural.height * totalScale
    const imgLeft = (STAGE_SIZE - displayW) / 2 + transform.offsetX
    const imgTop = (STAGE_SIZE - displayH) / 2 + transform.offsetY
    const relX = (displayW - CROP_DIAMETER) / 2 - transform.offsetX
    const relY = (displayH - CROP_DIAMETER) / 2 - transform.offsetY
    return { totalScale, displayW, displayH, imgLeft, imgTop, relX, relY }
  })()

  const handleApply = (): void => {
    const img = imageRef.current
    if (img === null || metrics === null || loadError) return
    try {
      const canvas = document.createElement('canvas')
      canvas.width = OUTPUT_SIZE
      canvas.height = OUTPUT_SIZE
      const ctx = canvas.getContext('2d')
      if (ctx === null) {
        setExportError(words.errorInvalidAvatar)
        return
      }
      ctx.imageSmoothingEnabled = true
      ctx.imageSmoothingQuality = 'high'
      const srcX = metrics.relX / metrics.totalScale
      const srcY = metrics.relY / metrics.totalScale
      const srcSize = CROP_DIAMETER / metrics.totalScale
      ctx.drawImage(img, srcX, srcY, srcSize, srcSize, 0, 0, OUTPUT_SIZE, OUTPUT_SIZE)

      let dataUrl = canvas.toDataURL('image/png')
      if (!isSafeProfileAvatarDataUrl(dataUrl)) {
        dataUrl = canvas.toDataURL('image/webp', 0.92)
      }
      if (!isSafeProfileAvatarDataUrl(dataUrl)) {
        setExportError(words.errorInvalidAvatar)
        return
      }
      setExportError(null)
      onApply(dataUrl)
    } catch {
      setExportError(words.errorInvalidAvatar)
    }
  }

  const renderPreview = (size: number) => {
    const ratio = size / CROP_DIAMETER
    return (
      <span
        className="avatar-crop-preview"
        style={{ ...profileColorStyle(color), width: size, height: size }}
        aria-hidden="true"
      >
        {metrics !== null && !loadError && (
          <img
            src={sourceUrl}
            alt=""
            draggable={false}
            style={{
              width: metrics.displayW * ratio,
              height: metrics.displayH * ratio,
              transform: `translate3d(${-metrics.relX * ratio}px, ${-metrics.relY * ratio}px, 0)`,
            }}
          />
        )}
      </span>
    )
  }

  return (
    <dialog
      ref={dialogRef}
      className="avatar-crop-dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={hintId}
      data-profile-avatar-cropper=""
      onCancel={(event) => {
        event.preventDefault()
        event.stopPropagation()
        onCancel()
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation()
        }
      }}
      onPointerDown={(event) => {
        pointerDownOnBackdropRef.current = event.target === event.currentTarget
      }}
      onClick={(event) => {
        if (
          event.target === event.currentTarget &&
          pointerDownOnBackdropRef.current &&
          dragRef.current === null
        ) {
          onCancel()
        }
        pointerDownOnBackdropRef.current = false
      }}
    >
      <div className="avatar-crop-panel">
        <header className="avatar-crop-header">
          <div className="avatar-crop-titles">
            <h2 id={titleId}>{words.cropAvatarTitle}</h2>
            <p id={hintId}>{words.cropAvatarHint}</p>
          </div>
          <button
            type="button"
            className="icon small"
            aria-label={common.close}
            title={common.close}
            onClick={onCancel}
          >
            {CLOSE}
          </button>
        </header>

        <div className="avatar-crop-stage-wrap">
          <div
            ref={stageRef}
            className={dragging ? 'avatar-crop-stage dragging' : 'avatar-crop-stage'}
            tabIndex={natural !== null && !loadError ? 0 : -1}
            role="application"
            aria-label={words.cropAvatarTitle}
            data-avatar-crop-stage=""
            onPointerDown={(event) => {
              if (event.button !== 0 || natural === null || loadError) return
              event.preventDefault()
              event.currentTarget.setPointerCapture(event.pointerId)
              dragRef.current = {
                pointerId: event.pointerId,
                startX: event.clientX,
                startY: event.clientY,
                startOffsetX: transform.offsetX,
                startOffsetY: transform.offsetY,
              }
              setDragging(true)
            }}
            onPointerMove={(event) => {
              const drag = dragRef.current
              if (drag === null || drag.pointerId !== event.pointerId || natural === null) return
              const dx = event.clientX - drag.startX
              const dy = event.clientY - drag.startY
              setTransform((prev) =>
                clampTransform(
                  {
                    zoom: prev.zoom,
                    offsetX: drag.startOffsetX + dx,
                    offsetY: drag.startOffsetY + dy,
                  },
                  natural,
                ),
              )
            }}
            onPointerUp={(event) => {
              if (dragRef.current?.pointerId !== event.pointerId) return
              if (event.currentTarget.hasPointerCapture(event.pointerId)) {
                event.currentTarget.releasePointerCapture(event.pointerId)
              }
              dragRef.current = null
              setDragging(false)
            }}
            onPointerCancel={(event) => {
              if (dragRef.current?.pointerId !== event.pointerId) return
              if (event.currentTarget.hasPointerCapture(event.pointerId)) {
                event.currentTarget.releasePointerCapture(event.pointerId)
              }
              dragRef.current = null
              setDragging(false)
            }}
            onKeyDown={(event) => {
              if (natural === null || loadError) return
              const step = event.shiftKey ? 18 : 6
              if (event.key === 'ArrowLeft') {
                event.preventDefault()
                setTransform((prev) =>
                  clampTransform({ ...prev, offsetX: prev.offsetX - step }, natural),
                )
              } else if (event.key === 'ArrowRight') {
                event.preventDefault()
                setTransform((prev) =>
                  clampTransform({ ...prev, offsetX: prev.offsetX + step }, natural),
                )
              } else if (event.key === 'ArrowUp') {
                event.preventDefault()
                setTransform((prev) =>
                  clampTransform({ ...prev, offsetY: prev.offsetY - step }, natural),
                )
              } else if (event.key === 'ArrowDown') {
                event.preventDefault()
                setTransform((prev) =>
                  clampTransform({ ...prev, offsetY: prev.offsetY + step }, natural),
                )
              } else if (event.key === '+' || event.key === '=') {
                event.preventDefault()
                stepZoom(ZOOM_BUTTON_STEP)
              } else if (event.key === '-' || event.key === '_') {
                event.preventDefault()
                stepZoom(-ZOOM_BUTTON_STEP)
              } else if (event.key === '0') {
                event.preventDefault()
                resetTransform()
              }
            }}
          >
            {!loadError && (
              <img
                ref={imageRef}
                src={sourceUrl}
                alt=""
                draggable={false}
                className="avatar-crop-image"
                style={
                  metrics !== null
                    ? {
                        width: metrics.displayW,
                        height: metrics.displayH,
                        transform: `translate3d(${metrics.imgLeft}px, ${metrics.imgTop}px, 0)`,
                        opacity: 1,
                      }
                    : { opacity: 0 }
                }
                onLoad={(event) => {
                  const { naturalWidth, naturalHeight } = event.currentTarget
                  if (
                    !Number.isFinite(naturalWidth) ||
                    !Number.isFinite(naturalHeight) ||
                    naturalWidth <= 0 ||
                    naturalHeight <= 0
                  ) {
                    setNatural(null)
                    setLoadError(true)
                    return
                  }
                  setLoadError(false)
                  setNatural({ width: naturalWidth, height: naturalHeight })
                  setTransform(INITIAL_TRANSFORM)
                }}
                onError={() => {
                  setLoadError(true)
                  setNatural(null)
                }}
              />
            )}
            <svg
              className="avatar-crop-overlay"
              viewBox={`0 0 ${STAGE_SIZE} ${STAGE_SIZE}`}
              aria-hidden="true"
            >
              <defs>
                <mask id={maskId}>
                  <rect width={STAGE_SIZE} height={STAGE_SIZE} fill="white" />
                  <circle cx={STAGE_CENTER} cy={STAGE_CENTER} r={CROP_RADIUS} fill="black" />
                </mask>
              </defs>
              <rect
                width={STAGE_SIZE}
                height={STAGE_SIZE}
                fill="rgba(8, 8, 12, 0.66)"
                mask={`url(#${maskId})`}
              />
              <g className={dragging ? 'avatar-crop-crosshair visible' : 'avatar-crop-crosshair'}>
                <line
                  x1={STAGE_CENTER}
                  y1={STAGE_CENTER - CROP_RADIUS}
                  x2={STAGE_CENTER}
                  y2={STAGE_CENTER + CROP_RADIUS}
                />
                <line
                  x1={STAGE_CENTER - CROP_RADIUS}
                  y1={STAGE_CENTER}
                  x2={STAGE_CENTER + CROP_RADIUS}
                  y2={STAGE_CENTER}
                />
                <circle cx={STAGE_CENTER} cy={STAGE_CENTER} r="3" />
              </g>
              <circle
                className="avatar-crop-ring"
                cx={STAGE_CENTER}
                cy={STAGE_CENTER}
                r={CROP_RADIUS}
              />
            </svg>
          </div>
        </div>

        {(loadError || exportError !== null) && (
          <p className="profiles-error avatar-crop-error" role="alert">
            {loadError ? words.invalidImage : exportError}
          </p>
        )}

        <div className="avatar-crop-zoom">
          <button
            type="button"
            className="icon small"
            aria-label={words.zoomOut}
            title={words.zoomOut}
            disabled={natural === null || loadError || transform.zoom <= MIN_ZOOM + 0.001}
            onClick={() => {
              stepZoom(-ZOOM_BUTTON_STEP)
            }}
          >
            {MINUS}
          </button>
          <input
            type="range"
            className="avatar-crop-slider"
            aria-label={words.zoom}
            data-avatar-crop-zoom=""
            min={MIN_ZOOM}
            max={MAX_ZOOM}
            step={0.01}
            disabled={natural === null || loadError}
            value={transform.zoom}
            onChange={(event) => {
              const parsed = Number.parseFloat(event.currentTarget.value)
              if (Number.isFinite(parsed) && parsed > 0) {
                applyZoom(parsed)
              }
            }}
          />
          <button
            type="button"
            className="icon small"
            aria-label={words.zoomIn}
            title={words.zoomIn}
            disabled={natural === null || loadError || transform.zoom >= MAX_ZOOM - 0.001}
            onClick={() => {
              stepZoom(ZOOM_BUTTON_STEP)
            }}
          >
            {PLUS}
          </button>
        </div>

        <div className="avatar-crop-bar">
          <div className="avatar-crop-previews">
            <span className="avatar-crop-preview-label">{words.cropPreview}</span>
            <div className="avatar-crop-preview-dots">
              {renderPreview(PREVIEW_LARGE_SIZE)}
              {renderPreview(PREVIEW_SMALL_SIZE)}
            </div>
          </div>
          <div className="avatar-crop-utils">
            <button
              type="button"
              className="secondary avatar-crop-util-btn"
              data-avatar-crop-change=""
              onClick={onChangePhoto}
            >
              {UPLOAD}
              <span>{words.changeAvatar}</span>
            </button>
            <button
              type="button"
              className="secondary avatar-crop-util-btn"
              data-avatar-crop-reset=""
              disabled={natural === null || loadError || isResetDisabled}
              onClick={resetTransform}
            >
              {words.reset}
            </button>
          </div>
        </div>

        <footer className="avatar-crop-footer">
          <button type="button" className="secondary" data-avatar-crop-cancel="" onClick={onCancel}>
            {common.cancel}
          </button>
          <button
            type="button"
            className="primary"
            data-avatar-crop-apply=""
            disabled={natural === null || loadError}
            onClick={handleApply}
          >
            {words.apply}
          </button>
        </footer>
      </div>
    </dialog>
  )
}
