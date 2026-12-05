/** Resident conversation navigation and Session-specific header content. */
import clsx from 'clsx'
import type { ConversationHeaderProps } from '../contract/slots.ts'
import { conversationPhase } from '../contract/snapshot.ts'
import css from './ConversationRoot.module.css'
import { isAyaPublicSurface } from './aya-public-surface.ts'
import { AyaPublicAccount } from './AyaPublicAccount.tsx'

/**
 * Keeps global navigation available before a Session exists.
 * @param props - Optional Session sources and authorized header slots.
 * @returns The persistent header with any selected Session's title and views.
 */
export function ConversationHeader({ sessionId, useSession, useConversation, renderSlot, ayaLocale }: ConversationHeaderProps) {
  const session = useSession(s => s)
  const conversation = useConversation(s => s)
  const blank = session === undefined || conversation === undefined
    || (session.blank && conversationPhase(session, conversation) === 'blank')
  const compact = isAyaPublicSurface()
  return (
    <header className={clsx(css.header, blank && css.headerBlank, compact && css.ayaHeader)} data-window-drag data-aya-public-header={compact ? '' : undefined}>
      <div className={css.headerLeading} data-conversation-header-leading="">
        {renderSlot('conversation.header.leading', {})}
      </div>
      {sessionId === undefined
        // The empty title row keeps the blank-Session header height, so the
        // Hero centers its input card at the same offset before a Session exists.
        ? <div className={css.titleRow} />
        : renderSlot('conversation.session.header', { hideChrome: blank, ...(compact ? { compact: true } : {}) })}
      {compact && <div className={css.ayaModelSeat} data-aya-header-model="" />}
      {compact && <AyaPublicAccount running={session?.running ?? false} {...(ayaLocale === undefined ? {} : { locale: ayaLocale })} />}
    </header>
  )
}
