// On a finished card of the board: the file the team delivered, when it is kept in Documentos. One small line
// that opens the document; the card itself keeps opening from the rest of its surface.
import type { ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import { navigate } from '../../store'
import type { KeptFiles } from './BoardDocs'
import { FileBadge } from './doc-ui'

export function DocBoardLine({ artifactIds, kept }: { artifactIds: string[]; kept: KeptFiles | undefined }): ReactNode {
  const hit = artifactIds.map((id) => kept?.saved[id]).find((x) => !!x)
  const doc = hit && kept?.tree.docs.find((d) => d.id === hit.docId && !d.trashedAt)
  if (!doc) return null
  return (
    <button
      className="dc-board-doc"
      title={L('ui.docs.docBoardLine.openInDocuments')}
      onClick={(e) => (e.stopPropagation(), navigate({ kind: 'documents', folder: doc.folderId, doc: doc.id }))}
    >
      <FileBadge kind={doc.kind} size={20} />
      <span>{doc.name}</span>
    </button>
  )
}
