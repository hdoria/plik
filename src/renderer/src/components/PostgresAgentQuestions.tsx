// A question an agent asked in its DM on PostgreSQL (src/core/postgres/agent-questions.ts), over the field: only to
// whoever asked, since only their own replies reach their pages. The card shows the question, a button per choice and
// Decline; each is a normal send in the DM (sendMessage) with the question's own send id, so sending it again writes
// it once and the server refuses an answer to a question no longer waiting. Typing in the field answers it too. Read
// from the replies the server keeps, so a reload or a restart shows the same; it goes once the server says it closed.
import { useEffect, useState, type ReactNode } from 'react'
import { type AgentQuestionView, questionClientId, type QuestionIntent } from '../../../shared/agent-questions'
import type { AgentReplyView } from '../../../shared/agents'
import { L } from '../../../shared/lang'
import { goesByItself, waitOn } from '../keep-keyboard'
import { serves } from '../served'
import { agentById, sendMessage, useStore } from '../store'
import { AskCard } from './Decisions'
import { Icon } from './ui'

// Around a question, in either form. It goes by itself, out of time or once it is answered, here or on another device; while
// an answer from here is sent, its buttons are off and the keyboard waits on it.
function Asked({ children, className, id, label }: { children: ReactNode; className?: string; id: string; label: string }): ReactNode {
  return (
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions -- It only follows the keyboard as a button in it is pressed.
    <div
      className={className}
      data-question={id}
      ref={goesByItself}
      role="group"
      aria-label={label}
      onClick={(click) => {
        waitOn(click.currentTarget, click)
      }}
    >
      {children}
    </div>
  )
}

export function AgentQuestionCard({ conversationId, question, agentId }: { conversationId: string; question: AgentQuestionView; agentId: string }): ReactNode {
  const agent = useStore((s) => agentById(s, agentId))
  // A send under way, or one the server took and whose news hasn't come yet: no second click.
  const [sending, setSending] = useState<'sending' | 'sent' | null>(null)
  const [expired, setExpired] = useState(() => Date.now() >= question.expiresAt)
  useEffect(() => {
    const timer = setTimeout(() => setExpired(true), Math.max(0, question.expiresAt - Date.now()))
    return () => clearTimeout(timer)
  }, [question.expiresAt])
  if (!agent || expired) return null
  const asks = L('ui.agentQuestions.asks', { name: agent.name })
  if (question.decisions?.length && serves('answerDecision', 'submitDecisions', 'cancelQuestion')) {
    return (
      <Asked id={question.id} label={asks}>
        <AskCard mode="answer" id={question.messageId} questions={question.decisions} {...(question.answers ? { saved: question.answers } : {})} badge={asks} />
      </Asked>
    )
  }
  const send = (text: string, intent: QuestionIntent): void => {
    if (sending) return
    setSending('sending')
    void sendMessage(conversationId, text, [], undefined, [], undefined, undefined, questionClientId(question.id, intent)).then((ok) => setSending(ok ? 'sent' : null))
  }
  return (
    <Asked className="approval approval--pending" id={question.id} label={asks}>
      <div className="approval__head">
        <span className="approval__badge">
          <Icon name="ask" size={13} />
          {asks}
        </span>
      </div>
      <h3 className="approval__title" tabIndex={-1}>
        {question.question}
      </h3>
      <div className="approval__actions">
        {question.choices.map((choice, i) => (
          <button key={choice} className={`btn ${i === 0 ? 'btn--primary' : ''}`} disabled={!!sending} onClick={() => send(choice, 'answer')}>
            {choice}
          </button>
        ))}
        <button className="btn btn--ghost approval__refuse-btn" disabled={!!sending} onClick={() => send(L('ui.agentQuestions.declineText'), 'decline')}>
          {L('ui.agentQuestions.decline')}
        </button>
      </div>
      <p className="approval__why">{L('ui.agentQuestions.typeHint')}</p>
    </Asked>
  )
}

// Over the field: the question waiting for this person here, if any (the server keeps one per DM).
export function AgentQuestions({ conversationId, replies }: { conversationId: string; replies: AgentReplyView[] }): ReactNode {
  if (!serves('sendMessage')) return null
  const waiting = replies.find((r) => r.question?.status === 'open')
  if (!waiting) return null
  return (
    <div className="tool-proposals" role="region" aria-label={L('ui.agentQuestions.region')}>
      <div className="tool-proposals__item">
        <AgentQuestionCard key={waiting.question!.id} conversationId={conversationId} question={waiting.question!} agentId={waiting.agentId} />
      </div>
    </div>
  )
}
