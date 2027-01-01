// Where a file stands when its folder asks for approval: the one chip a row shows, the calm banner on
// an open file, and the two answers a person gives ("Aprovar" or "Pedir ajuste"). The same buttons sit on
// the cards of "Pra você".
import { useEffect, useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import { L } from '../../../../shared/lang'
import type { Doc, DocsTree } from '../../../../shared/docs'
import { stopHeldKey } from '../../held-key'
import { goesByItself, waitOn } from '../../keep-keyboard'
import type { Click } from '../../keep-keyboard'
import { ownClick } from '../../repeat-click'
import { call } from '../../rpc'
import { toast } from '../../store'
import { message } from '../Invite'
import { Icon, type IconName } from '../ui'
import { useActors, useDocs, useMayApprove, useMayMakeOfficial, useRoutineOf } from './useDocs'

// ---------- the chip ----------

function Pill({ tone, icon, children }: { tone: 'neutral' | 'warn' | 'ok' | 'accent'; icon?: IconName; children: ReactNode }): ReactNode {
  return (
    <span className={`chip dc-pill dc-pill--${tone}`}>
      {icon && <Icon name={icon} size={11} />}
      {children}
    </span>
  )
}

// Only a file waiting for a yes needs to know who I am, so only that one reads the folders.
function ReviewChip({ doc }: { doc: Doc }): ReactNode {
  const { tree } = useDocs()
  const may = useMayApprove(tree, doc.folderId)
  // Nothing until the tree is here: a guess would flash the wrong word.
  if (!tree) return null
  return <Pill tone="warn">{may ? L('ui.docs.docStatus.waitsForYou') : L('ui.docs.docStatus.waitingForApproval')}</Pill>
}

// One chip at most: waiting or draft come first, then "Vivo" (kept up to date by a routine that still runs), then "Oficial".
export function StatusChip({ doc }: { doc: Doc }): ReactNode {
  const routine = useRoutineOf(doc.routineId)
  if (doc.status === 'review') return <ReviewChip doc={doc} />
  if (doc.status === 'draft') return <Pill tone="neutral">{L('ui.docs.docStatus.draft')}</Pill>
  if (doc.routineId && routine?.enabled) return <Pill tone="accent" icon="clock">{L('ui.docs.docStatus.live')}</Pill>
  if (doc.status === 'official') return <Pill tone="ok" icon="check">{L('ui.docs.docStatus.official')}</Pill>
  return null
}

// ---------- the two answers ----------

// What a button is pressed for is on its way, and the button is off: the keyboard waits on `place`, where Enter does nothing
// meanwhile, with the buttons after it for whoever has to press again.
export const waitAt = (place: RefObject<HTMLElement | null>, click: Click): void => {
  if (place.current) {
    waitOn(place.current, click)
  }
}

// A line to say what must change. Enter sends, Shift+Enter breaks the line, Esc gives up. Sent with its button, the keyboard
// goes back to the line, as if Enter had sent it from there.
function AskChanges({ busy, onSend, onCancel }: { busy: boolean; onSend: (note: string) => void; onCancel: () => void }): ReactNode {
  const [note, setNote] = useState('')
  const line = useRef<HTMLTextAreaElement>(null)
  const ready = !!note.trim() && !busy
  return (
    <div className="dc-ask-changes">
      <textarea
        ref={line}
        autoFocus
        rows={2}
        maxLength={1000}
        value={note}
        placeholder={L('ui.docs.docStatus.whatNeedsToChange')}
        aria-label={L('ui.docs.docStatus.whatNeedsToChange')}
        onChange={(e) => setNote(e.target.value)}
        onKeyDown={(e) => {
          // Not the one that gives up on an accent: that is the keyboard's.
          if (e.key === 'Escape' && !e.nativeEvent.isComposing) onCancel()
          else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && (ready || busy)) (e.preventDefault(), ready && !e.repeat && onSend(note.trim()))
        }}
      />
      <div className="dc-ask-changes__acts">
        <button className="btn btn--sm btn--ghost" onClick={onCancel}>
          {L('ui.docs.docStatus.cancel')}
        </button>
        <button
          className="btn btn--sm btn--primary"
          disabled={!ready}
          onClick={(click) => {
            onSend(note.trim())
            waitAt(line, click)
          }}
        >
          {busy ? L('ui.docs.docStatus.sending') : L('ui.docs.docStatus.sendRequest')}
        </button>
      </div>
    </div>
  )
}

// "Pedir ajuste" and "Aprovar" for one file, with the note field opening under them. `lead` is the sentence beside
// the buttons (the banner); `extra` goes before them (the card's "Abrir"). `title`: what says which file it is, where there is
// no `lead`, for the keyboard to wait on. Once decided it goes by itself, as the server says so.
export function DecideRow({ doc, lead, extra, bare, title }: { doc: Doc; lead?: ReactNode; extra?: ReactNode; bare?: boolean; title?: RefObject<HTMLElement | null> }): ReactNode {
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const askBtn = useRef<HTMLButtonElement>(null)
  const leadWords = useRef<HTMLParagraphElement>(null)
  const place = title ?? leadWords
  const back = useRef(false)
  // The note opens where the focus goes, and closing it gives the focus back: the Enter that did it may still be down.
  const pressedOn = useRef(new Map<string, EventTarget>())
  // Closing the note (Cancel, Esc or a sent request) gives the focus back to "Pedir ajuste" or, while that one is off, to
  // where the keyboard waits. Whoever went on elsewhere as it was sent stays there.
  useEffect(() => {
    if (asking || !back.current) {
      return
    }
    back.current = false
    // On the page or, for a click in Safari, on the list around the card: what closed had it.
    if (document.activeElement?.contains(askBtn.current) ?? true) {
      const there = askBtn.current?.disabled === true ? place : askBtn
      there.current?.focus()
    }
  }, [asking, place])
  const approve = (): void => {
    setBusy(true)
    call('docDecide', { id: doc.id, ok: true, version: doc.version }).then(
      () => (toast(L('ui.docs.docStatus.approvedThisIsNowTheOfficial')), setBusy(false)),
      (e: unknown) => (toast(`${L('ui.docs.docStatus.iCouldntApproveIt')} ${message(e)}`.trim()), setBusy(false))
    )
  }
  const askChanges = (note: string): void => {
    setBusy(true)
    call('docDecide', { id: doc.id, ok: false, note, version: doc.version }).then(
      () => (toast(doc.origin.conversationId ? L('ui.docs.docStatus.requestSentToTheAgent') : L('ui.docs.docStatus.changeNoted')), (back.current = true, setAsking(false)), setBusy(false)),
      (e: unknown) => (toast(`${L('ui.docs.docStatus.iCouldntSendTheRequest')} ${message(e)}`.trim()), setBusy(false))
    )
  }
  return (
    <div ref={goesByItself} className={`dc-decide ${bare ? 'dc-decide--bare' : ''}`} onKeyDownCapture={(e) => { stopHeldKey(e, pressedOn.current) }}>
      <div className="dc-decide__row">
        {lead && <p ref={leadWords} tabIndex={-1}>{lead}</p>}
        <span className="dc-decide__acts">
          {extra}
          {!asking && (
            <button ref={askBtn} className="btn btn--sm btn--ghost" disabled={busy} onClick={() => setAsking(true)}>
              {L('ui.docs.docStatus.askForChanges')}
            </button>
          )}
          {!asking && (
            <button
              className="btn btn--sm btn--primary"
              disabled={busy}
              onClick={(click) => {
                ownClick(approve)(click)
                waitAt(place, click)
              }}
            >
              <Icon name="check" size={13} /> {busy ? L('ui.docs.docStatus.approving') : L('ui.docs.docStatus.approve')}
            </button>
          )}
        </span>
      </div>
      {asking && <AskChanges busy={busy} onSend={askChanges} onCancel={() => (back.current = true, setAsking(false))} />}
    </div>
  )
}

// ---------- the banner ----------

// Between the open file's notices and the file itself: one calm line saying where it stands, and what to do.
export function DocStatusBanner({ doc, tree }: { doc: Doc; tree: DocsTree }): ReactNode {
  const may = useMayApprove(tree, doc.folderId)
  const mayCount = useMayMakeOfficial(tree, doc.folderId)
  const who = useActors()(doc.updatedBy)
  const words = useRef<HTMLParagraphElement>(null)
  const [busy, setBusy] = useState(false)
  const official = (): void => {
    setBusy(true)
    call('docMakeOfficial', { id: doc.id, version: doc.version }).then(
      () => (toast(L('ui.docs.docStatus.thisIsNowTheOfficialVersion')), setBusy(false)),
      (e: unknown) => (toast(`${L('ui.docs.docStatus.iCouldntMarkItAsOfficial')} ${message(e)}`.trim()), setBusy(false))
    )
  }
  if (doc.status === 'review') {
    if (may)
      return (
        <DecideRow
          doc={doc}
          lead={
            <>
              <b>{L('ui.docs.docStatus.itNeedsYourYes')}</b> {L('ui.docs.docStatus.nameSavedIt', { name: who.name })}
            </>
          }
        />
      )
    return (
      <div className="dc-decide dc-decide--quiet" role="status">
        <div className="dc-decide__row">
          <p>
            <b>{L('ui.docs.docStatus.waitingForApproval2')}</b>
          </p>
        </div>
      </div>
    )
  }
  if (doc.status === 'draft') {
    return (
      <div ref={goesByItself} className="dc-decide dc-decide--quiet" role="status">
        <div className="dc-decide__row">
          <p ref={words}>
            <b>{L('ui.docs.docStatus.draft2')}</b>
            {doc.statusNote.trim() && ` ${L('ui.docs.docStatus.changeAsked')} ${doc.statusNote.trim()}`}
          </p>
          {mayCount && (
            <button
              className="btn btn--sm btn--ghost"
              disabled={busy}
              onClick={(click) => {
                official()
                waitAt(words, click)
              }}
            >
              {L('ui.docs.docStatus.markAsOfficial')}
            </button>
          )}
        </div>
      </div>
    )
  }
  return null
}
