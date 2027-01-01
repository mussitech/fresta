import { Fragment, type ReactNode } from 'react'

/** The text with each of these kept apart, so that none reorders what is around it. */
export function isolated(
  text: string,
  names: string[],
  show: (name: string) => ReactNode = (name) => <bdi>{name}</bdi>,
): ReactNode {
  const escaped = names
    .filter((name) => name !== '')
    // The longest first: one name may be part of another.
    .toSorted((one, other) => other.length - one.length)
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  if (escaped.length === 0) return text
  return text
    .split(new RegExp(`(${escaped.join('|')})`))
    .map((part, index) => (index % 2 === 1 ? <Fragment key={index}>{show(part)}</Fragment> : part))
}
