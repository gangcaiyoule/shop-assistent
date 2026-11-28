import { cjk } from '@streamdown/cjk'
import { Streamdown, type Components } from 'streamdown'

const plugins = { cjk }
const components: Components = {
  table: ({ node: _node, children, ...props }) => (
    <div className="assistant-table-scroll" role="region" aria-label="回复中的表格，可横向滚动" tabIndex={0}>
      <table {...props}>{children}</table>
    </div>
  ),
}

export function AssistantMarkdown({ text, pending = false }: { text: string; pending?: boolean }) {
  return <Streamdown
    className="assistant-text"
    plugins={plugins}
    components={components}
    isAnimating={pending}
    parseIncompleteMarkdown={pending}
    controls={false}
    skipHtml
  >{text}</Streamdown>
}
