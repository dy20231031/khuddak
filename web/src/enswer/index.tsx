import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent, KeyboardEvent, ReactElement } from 'react'
import {
  ENSWER_DISABLED_MESSAGE,
  ENSWER_INPUT_PLACEHOLDER,
  ENSWER_LOADING_MESSAGE,
  enswerErrorMessage,
  enswerInitialSuggestions,
  enswerKindLabel,
  enswerShouldSend,
  normalizeEnswerReply,
  type EnswerUiCard as EnswerUiCardShape,
  type EnswerUiCardTone as EnswerUiCardToneShape,
  type EnswerUiKind as EnswerUiKindShape,
  type EnswerUiReply as EnswerUiReplyShape,
  type EnswerUiTable as EnswerUiTableShape,
} from './helpers.ts'
import './enswer.css'

export type EnswerUiCard = EnswerUiCardShape
export type EnswerUiCardTone = EnswerUiCardToneShape
export type EnswerUiKind = EnswerUiKindShape
export type EnswerUiReply = EnswerUiReplyShape
export type EnswerUiTable = EnswerUiTableShape
export type EnswerUiRole = 'employee' | 'admin'

export {
  ENSWER_DEFAULT_SUGGESTIONS,
  ENSWER_DISABLED_MESSAGE,
  ENSWER_ERROR_MESSAGE,
  ENSWER_INPUT_PLACEHOLDER,
  ENSWER_LOADING_MESSAGE,
  enswerErrorMessage,
  enswerInitialSuggestions,
  enswerKindLabel,
  enswerShouldSend,
  normalizeEnswerReply,
} from './helpers.ts'

export type EnswerChatProps = {
  role: 'employee' | 'admin'
  sendQuestion: (question: string) => Promise<EnswerUiReply>
  suggestions?: string[]
  disabled?: boolean
  title?: string
}

type ChatMessage =
  | { id: number; from: 'user'; text: string }
  | { id: number; from: 'assistant'; reply: EnswerUiReply }

function AssistantMessage({
  reply,
  disabled,
  onSuggestion,
}: {
  reply: EnswerUiReply
  disabled: boolean
  onSuggestion: (text: string) => void
}): ReactElement {
  const chips = reply.suggestions ?? []
  return (
    <div className={`enswer-msg enswer-msg-assistant enswer-kind-${reply.kind}`}>
      <div className="enswer-msg-head">
        <span className="enswer-role">ENSWER</span>
        {reply.kind !== 'answer' ? <span className="enswer-badge">{enswerKindLabel(reply.kind)}</span> : null}
      </div>
      <p className="enswer-bubble">{reply.answer}</p>
      {reply.cards && reply.cards.length > 0 ? (
        <div className="enswer-cards">
          {reply.cards.map((card, index) => (
            <div key={`${index}-${card.label}`} className={`enswer-card enswer-tone-${card.tone ?? 'default'}`}>
              <span className="enswer-card-label">{card.label}</span>
              <strong className="enswer-card-value">{card.value}</strong>
              {card.hint ? <span className="enswer-card-hint">{card.hint}</span> : null}
            </div>
          ))}
        </div>
      ) : null}
      {reply.tables && reply.tables.length > 0
        ? reply.tables.map((table, index) => (
            <div key={`${index}-${table.title}`} className="enswer-table-section">
              <details open={table.rows.length > 1}>
              <summary>{table.title}</summary>
              <div className="enswer-table-wrap" tabIndex={0} role="region" aria-label={table.title}>
              <table className="enswer-table" aria-label={table.title}>
                <thead>
                  <tr>
                    {table.columns.map((column, colIndex) => (
                      <th key={`${colIndex}-${column}`} scope="col" className={column==='건수'?'enswer-count':undefined}>
                        {column}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {table.rows.map((row, rowIndex) => (
                    <tr key={rowIndex}>
                      {table.columns.map((_, colIndex) => {
                        const cell = row[colIndex]
                        return <td key={colIndex}>{cell === null || cell === undefined ? '—' : String(cell)}</td>
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
              {table.note ? <p className="enswer-table-note">{table.note}</p> : null}
              </details>
            </div>
          ))
        : null}
      {chips.length > 0 ? (
        <div className="enswer-suggestions" role="group" aria-label="후속 질문">
          {chips.map((text, index) => (
            <button
              key={`${index}-${text}`}
              type="button"
              className="enswer-suggestion"
              disabled={disabled}
              onClick={() => onSuggestion(text)}
            >
              {text}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
}

export function EnswerChat(props: EnswerChatProps): ReactElement {
  const { role, sendQuestion, suggestions, disabled, title } = props
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [input, setInput] = useState('')
  const [pending, setPending] = useState(false)
  const pendingRef = useRef(false)
  const generationRef = useRef(0)
  const nextIdRef = useRef(1)
  const listRef = useRef<HTMLDivElement | null>(null)
  const isDisabled = disabled === true

  // A different role is a different conversation: drop messages, draft input and any in-flight response.
  useEffect(() => {
    generationRef.current += 1
    pendingRef.current = false
    nextIdRef.current = 1
    setMessages([])
    setInput('')
    setPending(false)
  }, [role])

  useEffect(() => {
    const node = listRef.current
    if (!node || !node.lastElementChild) return
    const last = node.lastElementChild
    // Keep the first line in view even when the table is taller than the window.
    const position = () => {
      if (!node.clientHeight) return
      const top = last.getBoundingClientRect().top - node.getBoundingClientRect().top
      node.scrollTop += top - 10
    }
    if (node.clientHeight) { position(); return }
    const observer = new ResizeObserver(() => {
      if (node.clientHeight) { position(); observer.disconnect() }
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [messages, pending])

  const initialSuggestions = useMemo(() => enswerInitialSuggestions(role, suggestions), [role, suggestions])

  const ask = useCallback(
    async (raw: string) => {
      const text = typeof raw === 'string' ? raw.trim() : ''
      if (!enswerShouldSend(text, isDisabled || pendingRef.current, pendingRef.current)) return
      const generation = generationRef.current
      const userId = nextIdRef.current++
      pendingRef.current = true
      setPending(true)
      setInput('')
      setMessages((previous) => [...previous, { id: userId, from: 'user', text }])
      try {
        const reply = normalizeEnswerReply(await sendQuestion(text))
        if (generation !== generationRef.current) return
        setMessages((previous) => [...previous, { id: nextIdRef.current++, from: 'assistant', reply }])
      } catch (error) {
        if (generation !== generationRef.current) return
        const reply: EnswerUiReply = { kind: 'error', answer: enswerErrorMessage(error) }
        setMessages((previous) => [...previous, { id: nextIdRef.current++, from: 'assistant', reply }])
      } finally {
        if (generation === generationRef.current) {
          pendingRef.current = false
          setPending(false)
        }
      }
    },
    [isDisabled, sendQuestion],
  )

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void ask(input)
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      void ask(input)
    }
  }

  return (
    <div className="enswer-chat" aria-label={title ?? 'ENSWER 채팅'}>
      {title ? <h2 className="enswer-title">{title}</h2> : null}
      <div className="enswer-messages" ref={listRef} aria-live="polite" aria-busy={pending}>
        {messages.length === 0 ? (
          <div className="enswer-empty">
            <p className="enswer-empty-title">{role==='employee'?'내 영수증에서 무엇을 찾을까요?':'어떤 지출을 확인할까요?'}</p>
            <p className="enswer-intro">{role==='employee'?'내가 등록한 영수증만 조회합니다.':'전체 사원의 내역과 현재 전표 대조 결과를 조회합니다.'}</p>
            <div className="enswer-suggestions" role="group" aria-label="추천 질문">
              {initialSuggestions.map((text, index) => (
                <button
                  key={`${index}-${text}`}
                  type="button"
                  className="enswer-suggestion"
                  disabled={isDisabled || pending}
                  onClick={() => void ask(text)}
                >
                  {text}
                  <svg aria-hidden="true" width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.7">
                    <path d="M4 10h12m-5-5 5 5-5 5"/>
                  </svg>
                </button>
              ))}
            </div>
          </div>
        ) : null}
        {messages.map((message,index) =>
          message.from === 'user' ? (
            <div key={message.id} className="enswer-msg enswer-msg-user">
              <span className="enswer-role">나</span>
              <p className="enswer-bubble">{message.text}</p>
            </div>
          ) : (
            <AssistantMessage
              key={message.id}
              reply={index===messages.length-1?message.reply:{...message.reply,suggestions:[]}}
              disabled={isDisabled || pending}
              onSuggestion={(text) => void ask(text)}
            />
          ),
        )}
        {pending ? (
          <div className="enswer-msg enswer-msg-assistant enswer-pending" role="status">
            <span className="enswer-role">엔서</span>
            <p className="enswer-bubble">{ENSWER_LOADING_MESSAGE}</p>
          </div>
        ) : null}
      </div>
      {isDisabled ? (
        <p className="enswer-disabled" role="status">
          {ENSWER_DISABLED_MESSAGE}
        </p>
      ) : null}
      <form className="enswer-form" onSubmit={onSubmit}>
        <textarea
          className="enswer-input"
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder={isDisabled ? ENSWER_DISABLED_MESSAGE : ENSWER_INPUT_PLACEHOLDER}
          aria-label="질문 입력"
          rows={1}
          maxLength={500}
          disabled={isDisabled}
        />
        <button
          type="submit"
          className="enswer-send"
          disabled={isDisabled || pending || input.trim().length === 0}
        >
          {pending ? '조회 중…' : '전송'}
        </button>
      </form>
      <p className="enswer-hint">Enter로 전송 · Shift+Enter로 줄바꿈</p>
    </div>
  )
}

export default EnswerChat
