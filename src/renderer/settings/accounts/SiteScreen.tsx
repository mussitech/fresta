import type { SiteInfo } from '../../../shared/logins.ts'
import { useText } from '../../text.ts'
import { Breadcrumb } from '../Breadcrumb.tsx'
import { hostOf } from './login-form.ts'
import { SiteForm } from './SiteForm.tsx'

interface Props {
  site: SiteInfo
  sites: SiteInfo[]
  onClose: () => void
}

/** The screen where a site gets its group, environment and other addresses. */
export function SiteScreen({ site, sites, onClose }: Props) {
  const { accounts: words, common } = useText()
  const host = hostOf(site.origin)
  return (
    <>
      <Breadcrumb parent={common.accounts} path={[host]} onBack={onClose} />
      <header>
        <h1>{host}</h1>
        <p>{words.siteIntro}</p>
      </header>
      <SiteForm start={site} sites={sites} onClose={onClose} />
    </>
  )
}
