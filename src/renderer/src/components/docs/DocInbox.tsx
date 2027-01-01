// The documents' part of "Pra você": files waiting for my yes, and dates found in files that are coming up.
// Same card look as the approvals beside them; one clear answer per card.
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { L } from '../../../../shared/lang'
import type { InboxDoc, InboxDocDate } from '../../../../shared/docs'
import { isTeam } from '../../../../shared/types'
import type { Click } from '../../keep-keyboard'
import { useAgentAccess } from '../../postgres-agents'
import { ownClick } from '../../repeat-click'
import { call } from '../../rpc'
import { onPostgres, serverTimeZone, serves } from '../../served'
import { navigate, toast, useStore } from '../../store'
import { Place, useLeaving } from '../agent-answer'
import { message } from '../Invite'
import { Modal } from '../Modal'
import { useDismissal } from '../NearRow'
import { Select } from '../Select'
import { ago, Icon } from '../ui'
import { FileBadge } from './doc-ui'
import { DecideRow, waitAt } from './DocStatus'
import { useActors } from './useDocs'

const where = (path: string[]): string => path.join(' › ')

function WaitingDoc({ item }: { item: InboxDoc }): ReactNode {
  const { doc, folderPath } = item
  const who = useActors()(doc.updatedBy)
  const open = (): void => navigate({ kind: 'documents', folder: doc.folderId, doc: doc.id })
  const card = useLeaving()
  const title = useRef<HTMLDivElement>(null)
  return (
    <div className="approval dc-ib" ref={card}>
      <div className="approval__head">
        <span className="approval__badge">
          <Icon name="clock" size={12} /> {L('ui.docs.docInbox.waitsForYou')}
        </span>
        <span className="small muted">
          {L('ui.docs.docInbox.nameSavedIt', { name: who.name })} · {ago(doc.updatedAt)}
        </span>
      </div>
      <div className="dc-ib__file">
        <FileBadge kind={doc.kind} size={32} />
        <div>
          <div className="approval__title" ref={title} tabIndex={-1}>{doc.name}</div>
          {folderPath.length > 0 && <div className="small muted">{L('ui.docs.docInbox.inWhere', { where: where(folderPath) })}</div>}
        </div>
      </div>
      {doc.summary && <p className="approval__why">{doc.summary}</p>}
      <DecideRow
        doc={doc}
        bare
        title={title}
        extra={
          <button className="btn btn--sm" onClick={open}>
            {L('ui.docs.docInbox.open')}
          </button>
        }
      />
    </div>
  )
}

// "12/03/2027" (pt) or "03/12/2027" (en), from the YYYY-MM-DD the file carries.
function dateText(iso: string): string {
  const [y, m, d] = iso.split('-')
  return L('ui.docs.docInbox.mDY', { d, m, y })
}

const leftText = (days: number): string =>
  days === 0 ? L('ui.docs.docInbox.today') : days === 1 ? L('ui.docs.docInbox.tomorrow') : days > 1 ? L('ui.docs.docInbox.inDaysDays', { days }) : days === -1 ? L('ui.docs.docInbox.wasDueYesterday') : L('ui.docs.docInbox.wasDueDaysDaysAgo', { days: -days })

type Destination = { value: string; label: string }

// One list for all the cards. A reminder can only go to a private conversation I already have.
function PostgresDates({ dates }: { dates: InboxDocDate[] }): ReactNode {
  const { you, agents, conversations, docsRev } = useStore(({ you, agents, conversations, docsRev }) => ({ you, agents, conversations, docsRev }))
  const available = useAgentAccess()?.service === 'available'
  const names = new Map(agents.filter(isTeam).map((a) => [a.id, a.name]))
  const options = conversations.flatMap((c) => {
    const label = names.get(c.name)
    return label && c.kind === 'dm' && you && c.owner === you && !c.archived && !c.pair ? [{ value: c.id, label }] : []
  })
  const issue = !available ? L('ui.postgresAgents.serviceOffMention') : !options.length ? L('ui.docs.dateReminder.noDm') : null
  const hour = new Intl.DateTimeFormat('en', { hour: '2-digit', hourCycle: 'h23', timeZone: serverTimeZone() ?? 'UTC' })
  const afterNine = Number(hour.format(Date.now())) >= 9
  return dates.map((item) => {
    const expired = item.daysLeft < 0 || (item.daysLeft === 0 && afterNine)
    return <DateCard key={item.date.id} item={item} reminder={{ options, issue, expired, you, docsRev }} />
  })
}

function ReminderConsent({ date, options, cancel, confirm }: {
  date: InboxDocDate['date']
  options: Destination[]
  cancel: () => void
  confirm: (click: Click, id: string) => void
}): ReactNode {
  const [choice, setChoice] = useState<string | null>(null)
  const selected = options.find((o) => o.value === choice)
  // Losing a DM clears the choice, even if that DM later appears again.
  useLayoutEffect(() => { if (!selected) setChoice(null) }, [selected])
  const sent = useRef(false)
  const submit = (click: Click): void => {
    if (!selected || sent.current) return
    sent.current = true
    confirm(click, selected.value)
  }
  return createPortal(
    <Modal title={L('ui.docs.dateReminder.review')} onClose={cancel}>
      <p className="modal__lead" style={{ overflowWrap: 'anywhere' }}><strong>{date.date} · {date.what}</strong></p>
      <p className="modal__lead">{L('ui.docs.dateReminder.disclosure', { date: dateText(date.date), zone: serverTimeZone() ?? 'UTC' })}</p>
      <p className="small modal__lead">{L('ui.docs.dateReminder.independent')}</p>
      <Select
        label={L('ui.docs.dateReminder.dm')}
        placeholder={L('ui.routines.pickAnAgent')}
        options={options}
        value={selected?.value ?? null}
        onChange={setChoice}
      />
      <footer className="modal__foot">
        <span className="grow" />
        <button className="btn btn--ghost btn--sm" autoFocus onClick={cancel}>{L('ui.dialogs.cancel')}</button>
        <button className="btn btn--primary btn--sm" disabled={!selected} onClick={submit}>{L('ui.docs.dateReminder.confirm')}</button>
      </footer>
    </Modal>,
    document.body
  )
}

type Reminder = { options: Destination[]; issue: string | null; expired: boolean; you: string; docsRev: number }

function DateCard({ item, reminder }: { item: InboxDocDate; reminder?: Reminder }): ReactNode {
  const { date, doc, folderPath, daysLeft } = item
  const [busy, setBusy] = useState<'remind' | 'dismiss' | null>(null)
  const [choosing, setChoosing] = useState(false)
  const offered = serves('docRemind') && !reminder?.expired
  const enabled = offered && !reminder?.issue
  useLayoutEffect(() => setChoosing(false), [enabled, reminder?.you, reminder?.docsRev, date.date, date.what])
  const card = useLeaving()
  const title = useRef<HTMLDivElement>(null)
  const open = (): void => navigate({ kind: 'documents', folder: doc.folderId, doc: doc.id })
  const remind = (click: Click, conversationId?: string): void => {
    if (!enabled || (reminder && !conversationId)) return
    // First of all the window closes, and gives the keyboard back to the button that opened it: off by then, it couldn't take it.
    flushSync(() => {
      setChoosing(false)
    })
    setBusy('remind')
    call('docRemind', { id: date.id, ...(reminder ? { conversationId, consent: true } : {}) }).then(
      () => (toast(reminder ? L('ui.docs.dateReminder.created') : L('ui.docs.docInbox.reminderCreatedYouGetThe')), setBusy(null)),
      (e: unknown) => (toast(`${L('ui.docs.docInbox.iCouldntCreateTheReminder')} ${message(e)}`.trim()), setBusy(null))
    )
    waitAt(title, click)
  }
  const dismiss = (): void => {
    setBusy('dismiss')
    call('docDateDismiss', { id: date.id }).then(
      () => (toast(L('ui.docs.docInbox.ignoredThisDateWillNotShow')), setBusy(null)),
      (e: unknown) => (toast(`${L('ui.docs.docInbox.iCouldntIgnoreIt')} ${message(e)}`.trim()), setBusy(null))
    )
  }
  return (
    <div className="approval dc-ib" ref={card}>
      <div className="approval__head">
        <span className="approval__badge">
          <Icon name="clock" size={12} /> {leftText(daysLeft)}
        </span>
      </div>
      <div className="approval__title" ref={title}>
        {date.what}: {dateText(date.date)}
      </div>
      <div className="dc-ib__file">
        <FileBadge kind={doc.kind} size={26} />
        <div className="small muted">
          {doc.name}
          {folderPath.length > 0 && ` · ${where(folderPath)}`}
        </div>
      </div>
      {offered && reminder?.issue && <p className="small muted">{reminder.issue}</p>}
      <div className="dc-decide__acts dc-ib__acts">
        {enabled && (
          <button
            className="btn btn--sm btn--primary"
            disabled={busy !== null}
            onClick={(click) => {
              // Safari focuses no button for a click, but the list around it, and the window would scroll there as it closes.
              click.currentTarget.focus({ preventScroll: true })
              ownClick(() => {
                if (reminder) {
                  setChoosing(true)
                } else {
                  remind(click)
                }
              })(click)
            }}
          >
            {busy === 'remind' ? L('ui.docs.docInbox.creating') : L('ui.docs.docInbox.createReminder')}
          </button>
        )}
        <button className="btn btn--sm" onClick={open}>
          {L('ui.docs.docInbox.open')}
        </button>
        {serves('docDateDismiss') && (
          <button
            className="btn btn--sm btn--ghost"
            disabled={busy !== null}
            onClick={(click) => {
              ownClick(dismiss)(click)
              waitAt(title, click)
            }}
          >
            {L('ui.docs.docInbox.ignore')}
          </button>
        )}
      </div>
      {choosing && reminder && enabled && (
        <ReminderConsent date={date} options={reminder.options} cancel={() => setChoosing(false)} confirm={remind} />
      )}
    </div>
  )
}

// Each card goes by itself once the server says it is settled, and its list takes the keyboard it had: Tab goes on to the
// first one left or, after the last, to what comes next in the page.
export function DocInboxSections({ docs, dates }: { docs: InboxDoc[]; dates: InboxDocDate[] }): ReactNode {
  const { stays: docsStay } = useDismissal(docs.length > 0)
  const { stays: datesStay } = useDismissal(dates.length > 0)
  const docsTitle = L('ui.docs.docInbox.documentsWaitingForYouDocscount', { docsCount: docs.length })
  const datesTitle = L('ui.docs.docInbox.datesInDocumentsDatescount', { datesCount: dates.length })
  return (
    <>
      {docs.length > 0 && <div className="caps-title">{docsTitle}</div>}
      {docsStay && (
        <Place className="stack-list" name={docsTitle}>
          {docs.map((x) => (
            <WaitingDoc key={x.doc.id} item={x} />
          ))}
        </Place>
      )}
      {dates.length > 0 && <div className="caps-title">{datesTitle}</div>}
      {datesStay && (
        <Place className="stack-list" name={datesTitle}>
          {onPostgres() ? <PostgresDates dates={dates} /> : dates.map((x) => (
            <DateCard key={x.date.id} item={x} />
          ))}
        </Place>
      )}
    </>
  )
}
