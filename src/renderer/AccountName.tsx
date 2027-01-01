import { visible } from '../shared/unseen.ts'

/** An account name or username on a screen: what hides in it is shown, and it reorders nothing. */
export function AccountName({ name }: { name: string }) {
  return <bdi>{visible(name)}</bdi>
}
