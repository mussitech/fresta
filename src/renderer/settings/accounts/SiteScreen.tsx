import type { SiteInfo } from '../../../shared/logins.ts'
import { siteNameOf } from '../../../shared/permissions.ts'
import { useText } from '../../text.ts'
import { Breadcrumb } from '../Breadcrumb.tsx'
import { SiteForm } from './SiteForm.tsx'

interface Props {
  site: SiteInfo
  sites: SiteInfo[]
  onClose: () => void
}

/** The screen where a site gets its group, environment and other addresses. */
export function SiteScreen({ site, sites, onClose }: Props) {
  const { accounts: words, common } = useText()
  const name = siteNameOf(site.origin)
  return (
    <>
      <Breadcrumb parent={common.accounts} path={[name]} onBack={onClose} />
      <header>
        <h1>{name}</h1>
        <p>{words.siteIntro}</p>
      </header>
      <SiteForm start={site} sites={sites} onClose={onClose} />
    </>
  )
}
