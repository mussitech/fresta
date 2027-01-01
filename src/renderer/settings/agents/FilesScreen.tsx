import { AGENT_FILE_LEVELS, type Settings } from '../../../shared/settings.ts'
import { DOWNLOAD, UPLOAD } from '../../icons.tsx'
import { useText } from '../../text.ts'
import { Choices } from './Choices.tsx'
import { useAgentLevels } from './useAgentLevels.ts'

/** What agents may send and download without asking. */
export function FilesScreen({ settings }: { settings: Settings }) {
  const { agents: words, settings: titles } = useText()
  const { may } = words
  const { isFailed, change } = useAgentLevels(settings)
  const options = (texts: typeof may.uploadLevel, warns: boolean) =>
    AGENT_FILE_LEVELS.map((value) => ({
      value,
      ...texts[value],
      isWarning: warns && value === 'any-site',
    }))
  return (
    <>
      <header>
        <h1>{titles.files}</h1>
        <p>{words.filesIntro}</p>
      </header>
      <section className="card may">
        <Choices
          label={may.upload}
          icon={UPLOAD}
          name="agent-uploads"
          options={options(may.uploadLevel, true)}
          value={settings.agentUploads}
          onPick={(agentUploads) => {
            change({ agentUploads })
          }}
        />
        <Choices
          label={may.download}
          icon={DOWNLOAD}
          name="agent-downloads"
          options={options(may.downloadLevel, false)}
          value={settings.agentDownloads}
          note={may.downloadNote}
          onPick={(agentDownloads) => {
            change({ agentDownloads })
          }}
        />
        {isFailed && (
          <p className="may-error" role="alert">
            {may.failed}
          </p>
        )}
      </section>
    </>
  )
}
