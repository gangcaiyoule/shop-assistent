import type { ComponentProps } from 'react'
import { ChatComposerMenu } from './chat-composer-menu'
import { WorkspacePicker } from './workspace-picker'

export function ChatComposerControls({ workspacePicker, ...menuProps }: ComponentProps<typeof ChatComposerMenu> & {
  workspacePicker: Omit<ComponentProps<typeof WorkspacePicker>, 'compact'> | null
}) {
  return <>
    <ChatComposerMenu {...menuProps} />
    {workspacePicker && <div className="composer-context"><WorkspacePicker {...workspacePicker} compact /></div>}
  </>
}
