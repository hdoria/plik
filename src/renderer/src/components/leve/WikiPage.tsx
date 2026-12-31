// One page of what the team knows, as Leve reads it (prototype "O que o time sabe · Uma página"):
// a tile and the title, who changed it last, and the page in sections whose "Label: value" lines
// read as rows. "Editar" opens the wiki's own editor, where everything can be changed.
import { useCallback, useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import { call } from '../../rpc'
import { navigate, useStore } from '../../store'
import { NoAnswerCame, useAnswer, WhatCame } from '../agent-answer'
import { ReplyText } from '../Conversation'
import { isRefusal, WikiView } from '../Wiki'
import { Icon } from '../ui'
import { useNow } from './hooks'
import { ago, sectionsOf } from './leve-data'

interface NotRead {
  couldnt: string
  // The last answer that came had nothing. A failure after it is still one to say.
  gone: boolean
  name: string
  reading: Omit<ReturnType<typeof useAnswer>, 'value'>
}
// A page or the list that didn't come: said where it would be, as in the folders, and over what is still there. That no answer
// came is what the button is for.
export function WikiNotRead({ couldnt, gone, name, reading: { lost, onRetry, why } }: NotRead): ReactNode {
  const text = why === L('ui.rpc.notAnswered') ? couldnt : `${couldnt} ${why}`
  return (
    <WhatCame gone={gone && lost === 0} lost={lost} name={name}>
      {lost > 0 && <NoAnswerCame buttonClassName="lv-link" className="lv-calm" lost={lost} onRetry={onRetry} text={text} tryAgain={L('ui.leve.folder.tryAgain')} />}
    </WhatCame>
  )
}

export function LeveWikiPage({ title }: { title: string }): ReactNode {
  const rev = useStore((s) => s.wikiRev)
  const agents = useStore((s) => s.agents)
  const now = useNow()
  const read = useCallback(async () => await call('wikiPage', { title }), [title])
  const { value: page, ...reading } = useAnswer(read, rev, isRefusal)
  const [editing, setEditing] = useState(false)
  const back = (
    <button className="lv-back" onClick={() => (editing ? setEditing(false) : navigate({ kind: 'arquivos', tab: 'sabe' }))}>
      <Icon name="chevronBack" size={15} /> {editing ? title : L('ui.leve.wikiPage.whatTheTeamKnows')}
    </button>
  )
  if (editing)
    return (
      <div className="lv-page lv-mid">
        {back}
        <div className="lv-inside">
          <WikiView />
        </div>
      </div>
    )
  if (page === undefined && reading.lost === 0) return <div className="lv-page lv-wiki" />
  const notRead = <WikiNotRead couldnt={L('ui.leve.wikiPage.iCouldntOpenThisPage')} gone={page === null} name={title} reading={reading} />
  if (!page)
    return (
      <div className="lv-page lv-wiki">
        {back}
        {notRead}
        {reading.lost === 0 && <p className="lv-calm">{L('ui.leve.wikiPage.thisPageNoLongerExists')}</p>}
      </div>
    )
  const who = page.updatedBy === 'me' ? L('ui.leve.wikiPage.you') : page.updatedBy === 'outside' ? L('ui.leve.wikiPage.anotherApp') : (agents.find((a) => a.id === page.updatedBy)?.name ?? L('ui.leve.wikiPage.team'))
  return (
    <div className="lv-page lv-wiki">
      <div className="lv-wiki__top">
        {back}
        <button className="lv-btn" onClick={() => setEditing(true)}>
          {L('ui.leve.wikiPage.edit')}
        </button>
      </div>
      {notRead}
      <header className="lv-wiki__head">
        <span className="lv-wiki__tile" aria-hidden>
          <Icon name="book" size={24} />
        </span>
        <div>
          <h1 className="lv-wiki__title">{page.title}</h1>
          <p className="lv-wiki__by">{L('ui.leve.wikiPage.whoUpdatedItAgo', { who, ago: ago(page.updatedAt, now) })}</p>
        </div>
      </header>
      {sectionsOf(page.body).map((s, i) => (
        <section key={i} className="lv-wiki__sec">
          {s.title && <h2>{s.title}</h2>}
          {s.blocks.map((b, j) =>
            b.kind === 'row' ? (
              <div key={j} className="lv-wiki__row">
                <span>{b.label}</span>
                <span>
                  <ReplyText text={b.value} />
                </span>
              </div>
            ) : (
              <div key={j} className="md lv-wiki__text">
                <ReplyText text={b.text} />
              </div>
            )
          )}
        </section>
      ))}
    </div>
  )
}
