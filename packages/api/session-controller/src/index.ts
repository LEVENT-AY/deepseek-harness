/** Session Remote owner: cold reads, explicit Agent commands, and live control state. */

import type { Agent } from '@deepseek-ai/dsh-agent'
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { errorChain, type MessageSource } from '@deepseek-ai/dsh-llm'
import type { FileUploadReceiptId } from '@deepseek-ai/dsh-client-file-upload'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-projection-cache'
import type { SessionObservation } from '@deepseek-ai/dsh-session-query'
import { Remote, RemoteError, TypertRemoteService, principalOf, type Principal } from '@deepseek-ai/dsh-typert-protocol'
import { canonicalClientTimeZone } from '@deepseek-ai/dsh-util-time'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type {} from '@deepseek-ai/dsh-api-remote-access'
import {
  ApiSessionAgentController,
  type ApiSessionAgentResult,
} from './agent.ts'
import { SessionCommandController, hasPromptContent } from './commands.ts'
import { resolveSessionResource } from './session-resource.ts'
import { SessionControlController } from './control.ts'
import { HistoryController, resolveHistoryRequest } from './history/controller.ts'
import { pagePresentation, rejectNotFound } from './history.ts'
import { StateController } from './state/controller.ts'
import { WebController } from './web/controller.ts'
import { ApiSessionList } from './list.ts'
import { SessionSkillCatalog } from './skill-catalog.ts'
import { SessionMediaReferences } from './media-references.ts'
import { ArchivedSessionGate } from './archived-session-gate.ts'
import type {
  ModelSelection,
  SessionAttachmentRequest,
  SessionAttachmentValue,
  SessionCancelRequest,
  SessionCancelValue,
  SessionControlFrame,
  SessionCreateRequest,
  SessionCreateValue,
  SessionFollowFrame,
  SessionFollowRequest,
  SessionForkRequest,
  SessionForkValue,
  SessionListRequest,
  SessionListValue,
  SessionEventsPage, SessionPageRequest, SessionEventFrame, SessionObserveEventRequest,
  SessionProjectionFrame, SessionStateRequest, SessionState, SessionWaitRequest, SessionWaitValue,
  SessionPromptRequest,
  SessionPromptValue,
  SessionRenameRequest,
  SessionRenameValue,
  SessionSearchRequest,
  SessionSearchValue,
  SessionSelectModelRequest,
  SessionSelectModelValue,
  SessionProjectionsRequest,
  SessionProjectionsValue,
  SessionUpdateQueueRequest,
  SessionUpdateQueueValue,
} from './types.ts'

export type * from './types.ts'
export { ApiSessionNotFound } from './agent.ts'
export { SessionSkillCatalog } from './skill-catalog.ts'

declare module '@deepseek-ai/cordis' {
  interface Events {
    /** Deployment-owned public session creation; no browser filesystem or preset authority.
     * @mode waterfall
     */
    'aya-public/session-create'(principal: Principal, request: SessionCreateRequest, next: () => Promise<{request: SessionCreateRequest; selection: ModelSelection} | undefined>): Promise<{request: SessionCreateRequest; selection: ModelSelection} | undefined>
    /** Optional metadata-only native provisioning. The deployment must authorize
     * the request and durably register the committed session before returning it.
     * Undefined preserves the existing text admission path. @mode waterfall
     */
    'aya-public/session-provision'(principal: Principal, request: SessionCreateRequest, create: (request: SessionCreateRequest) => Promise<SessionCreateValue>, next: () => Promise<SessionCreateValue | undefined>): Promise<SessionCreateValue | undefined>
    /** Refresh deployment-owned routes before building the native catalog.
     * @mode waterfall
     */
    /** Deployment-owned catalog projection.
     * @mode waterfall
     */
    /** Deployment-owned model authorization.
     * @mode waterfall
     */
    'aya-public/model-select'(principal: Principal, request: SessionSelectModelRequest, next: () => Promise<boolean>): Promise<boolean>
    /** Deployment-owned prompt admission.
     * @mode waterfall
     */
    'aya-public/prompt'(principal: Principal, request: SessionPromptRequest, signal: AbortSignal, next: () => Promise<boolean>): Promise<boolean>
    /** Deployment-owned dispatch to the authoritative Session runtime. Undefined delegates to local admission.
     * @mode waterfall
     */
    'aya-public/signed-prompt'(principal: Principal, request: SessionPromptRequest, model: (selection?: ModelSelection) => Promise<ModelSelection | undefined>, attachments: () => Promise<readonly { fileName: string; base64: string }[]>, signal: AbortSignal, next: () => Promise<SessionPromptValue | undefined>): Promise<SessionPromptValue | undefined>
    /** Deployment-owned cancellation for the same authenticated Session.
     * @mode waterfall
     */
    'aya-public/signed-cancel'(principal: Principal, request: SessionCancelRequest, next: () => Promise<SessionCancelValue | undefined>): Promise<SessionCancelValue | undefined>
    /** Follow browser-safe records from the deployment-owned Session runtime.
     * @mode waterfall
     */
    'aya-public/signed-follow'(principal: Principal, request: SessionFollowRequest, opening: () => AsyncIterable<SessionFollowFrame>, signal: AbortSignal, next: () => Promise<AsyncIterable<SessionFollowFrame> | undefined>): Promise<AsyncIterable<SessionFollowFrame> | undefined>
  }
  interface Context {
    /** Host Session business API and Remote namespace owner. */
    sessionController: SessionController
  }
}

/** Session Controller deployment policy. */
export interface Config {
  /** Moved to the `workspace-files` plugin; a value here fails configuration loading. */
  readonly nativeOpen?: never
  /** Positive integral milliseconds of list work before yielding between complete rows. */
  readonly listWorkSliceMs?: number
}

/** Deployment policy after schema defaults have been applied. */
type ResolvedConfig = Config & { readonly listWorkSliceMs: number }

/** Host service backing the generated `ctx.remote.session` namespace. */
export class SessionController extends TypertRemoteService {
  static inject = [
    'agentDefaultModel',
    'agents',
    'attachments',
    'fileUploads',
    'llm',
    'remoteAccess',
    'sessions',
    'sessionProjections',
    'sessionQuery',
    'typert',
    'typertGateway',
    'workspaceRegistry',
  ]

  static Config: z<Config, ResolvedConfig> = z.object({
    nativeOpen: z.never().description('Moved to the workspace-files plugin configuration.'),
    listWorkSliceMs: z.natural().min(1).default(16),
  })

  private historyController!: HistoryController
  private stateController!: StateController
  private webController!: WebController

  private agents!: ApiSessionAgentController
  private commands!: SessionCommandController
  private controlState!: SessionControlController
  private listState!: ApiSessionList
  private readonly listWorkSliceMs: number
  private readonly promotions = new Set<Promise<void>>()

  /**
   * @param ctx - Host context containing the Session capability assembly.
   * @param config - list-scheduling deployment policy.
   */
  constructor(ctx: Context, config: Config) {
    super(ctx, 'sessionController', { namespace: 'session' })
    this.listWorkSliceMs = SessionController.Config(config).listWorkSliceMs
  }

  protected async [Service.init](): Promise<void> {
    const ctx = this.ctx
    ctx.typert.resources.register('session', { resolve: resolveSessionResource })
    this.agents = new ApiSessionAgentController(ctx)
    this.agents.initialize()
    this.commands = new SessionCommandController(ctx, this.agents, process.cwd())
    ctx.effect(() => ctx.fileUploads.registerAgentResolver(async (sessionId) => {
      const result = await this.agents.resolveAgent(sessionId)
      if ('error' in result) throw result.error
      return result.agent
    }), 'session-controller: file-upload Agent resolver')
    this.controlState = new SessionControlController(ctx)
    // Registered before history so reverse-order teardown closes every
    // follower before waiting for already-admitted promotions.
    ctx.effect(() => async () => {
      await Promise.allSettled([...this.promotions])
    }, 'session-controller.promotions')
    // Assistant-stream observation must be live before the list read yields: an Agent's
    // opening frame arriving during that await would otherwise have no listener.
    this.historyController = new HistoryController(ctx)
    this.stateController = new StateController(ctx, this.historyController)
    this.webController = new WebController(ctx, this.historyController, (observation) => { this.promote(observation) })
    this.listState = new ApiSessionList(ctx, this.listWorkSliceMs)
    await this.commands.initialize()
    ctx.fiber.assertActive()
    await this.listState.initialize()
    ctx.fiber.assertActive()
    ctx.plugin(SessionMediaReferences)
    ctx.plugin(SessionSkillCatalog)
    // An archived Session, or a subagent descendant of one, runs no model step
    // until it is restored; what it still runs is stopped by the owners that
    // answer the Workspace registry's archive-admission events.
    ctx.plugin(ArchivedSessionGate)

    ctx.on('session/created', (session) => {
      ctx.emit('api-session/added', this.listState.summaryFor(session))
    })
    ctx.on('session/disposed', (session) => {
      ctx.emit('api-session/removed', session.id)
    })
    const publishAgentAvailability = ({ agent }: { agent: Agent }): undefined => {
      if (ctx.sessions.get(agent.id) === agent.session) {
        ctx.emit('api-session/added', this.listState.summaryFor(agent.session))
      }
    }
    ctx.on('agent/created', publishAgentAvailability)
    ctx.on('agent/disposed', publishAgentAvailability)
    ctx.on('agent/status', ({ agent, status }) => {
      ctx.emit('api-session/status', agent.id, status === 'running')
    })
    ctx.on('agent/error', ({ agent, error }) => {
      ctx.emit('api-session/error', agent.id, errorChain(error))
    })
    ctx.on('session/event', (session, event) => {
      if (event.type !== 'user/message' || event.data.source.kind !== 'user') return
      ctx.emit('api-session/activity', session.id, event.time)
    })
  }

  /**
   * Request background activation through the existing Session Agent controller.
   * @param observation - owned lease disposed by the background task; callers retain their own lease separately.
   */
  private promote(observation: SessionObservation): void {
    const sessionId = observation.header.id
    const task = (async () => {
      using ownedObservation = observation
      const result = await this.agents.resolveObservedAgent(ownedObservation)
      if ('error' in result) this.ctx.emit('api-session/error', sessionId, result.error.message)
    })().catch((error: unknown) => {
      this.ctx.logger.error(`session-controller: background activation for "${sessionId}" failed: ${errorChain(error)}`)
    })
    this.promotions.add(task)
    void task.finally(() => { this.promotions.delete(task) })
  }

  /**
   * Resolve or resume one ordinary Session for another Host API domain.
   * @param sessionId - Session identity whose Agent owns the operation.
   * @returns the live Agent or the stable Session-domain failure.
   */
  resolveAgent(sessionId: SessionId): Promise<ApiSessionAgentResult> {
    return this.agents.resolveAgent(sessionId)
  }

  /**
   * Read all visible Session rows without resuming an Agent.
   * @param _request - reserved empty list request.
   * @param signal - cancellation for persistence reads and summary generation.
   * @returns visible Session summaries ordered by activity.
   */
  @Remote('list')
  async list(_request: SessionListRequest, signal: AbortSignal): Promise<SessionListValue> {
    const items = await this.listState.list(signal)
    return { items: items.filter(item => this.ctx.remoteAccess.allows({ kind: 'session', id: item.sessionId })) }
  }

  /**
   * Search visible Session content without resuming an Agent. A non-owner
   * receives only the hits whose Session `allows()` admits; `hasMore`
   * describes the bounded result before that filtering.
   * @param request - literal message-content query.
   * @param signal - cancellation for list and search reads.
   * @returns authorized bounded Session search results.
   */
  @Remote('search')
  async search(request: SessionSearchRequest, signal: AbortSignal): Promise<SessionSearchValue> {
    const result = await this.listState.search(request.query, signal)
    return { ...result, items: result.items.filter(item => this.ctx.remoteAccess.allows({ kind: 'session', id: item.sessionId })) }
  }

  /**
   * Create one ordinary Session for a new conversation, reusing the named blank Session while it is reusable.
   * @param request - optional blank Session to reuse, location, and Agent preset.
   * @returns the created or reused Session identity and its preset when configured.
   */
  @Remote('create')
  async create(request: SessionCreateRequest): Promise<SessionCreateValue> {
    const principal = principalOf(this.ctx.invocation)
    if (principal === undefined || String(principal.kind) !== 'aya-user') return this.commands.create(request)
    const provisioned = await this.ctx.waterfall('aya-public/session-provision', principal, request, admitted => this.commands.create(admitted), () => Promise.resolve(undefined))
    if (provisioned !== undefined) return provisioned
    const admission = await this.ctx.waterfall('aya-public/session-create', principal, request, () => Promise.resolve(undefined))
    if (admission === undefined) throw new RemoteError('gateway/bad-request', 'Public session unavailable', {})
    const created = await this.commands.create(admission.request)
    await this.commands.selectModel({sessionId: created.sessionId, ...admission.selection}, false)
    this.ctx.remoteAccess.invalidate(principal)
    return created
  }

  /**
   * Select one Session-local model after explicitly resuming the Session; save the default in the background.
   * @param request - Session identity and requested model selection.
   * @returns the normalized selection installed for the Session, without waiting for default persistence.
   */
  @Remote('selectModel')
  async selectModel(request: SessionSelectModelRequest): Promise<SessionSelectModelValue> {
    const principal = principalOf(this.ctx.invocation)
    if (principal === undefined || String(principal.kind) !== 'aya-user') return this.commands.selectModel(request)
    if (!await this.ctx.waterfall('aya-public/model-select', principal, request, () => Promise.resolve(false))) throw new RemoteError('gateway/bad-request', 'Model unavailable for this plan', {})
    return this.commands.selectModel(request, false)
  }

  /**
   * Rename one Session after explicitly resuming it.
   * @param request - Session identity and proposed title.
   * @returns the accepted title and durable event sequence.
   */
  @Remote('rename')
  rename(request: SessionRenameRequest): Promise<SessionRenameValue> {
    return this.commands.rename(request)
  }

  /**
   * Fork one cold-readable exact event prefix into a new Session. An omitted
   * boundary selects the latest completed-turn prefix; an open cut receives
   * synthetic fork closers.
   * @param request - source Session, optional exact inclusive event boundary, migration preflight choice, and child origin.
   * @returns the new Session identity.
   */
  @Remote('fork')
  fork(request: SessionForkRequest): Promise<SessionForkValue> {
    return this.commands.fork(request)
  }

  /**
   * Admit one prompt after explicitly resuming its Session.
   * @param request - Session identity, prompt content, source metadata, and delivery mode.
   * @param signal - caller cancellation before prompt admission begins.
   * @returns acknowledgement that the Agent accepted the prompt.
   */
  @Remote('prompt')
  async prompt(request: SessionPromptRequest, signal: AbortSignal): Promise<SessionPromptValue> {
    signal.throwIfAborted()
    if (request.content.length > 0 && !hasPromptContent(request.content)) {
      throw new RemoteError('gateway/bad-request', 'prompt content must include non-whitespace text or an attachment', {})
    }
    const clientTimeZone = request.clientTimeZone === undefined
      ? undefined
      : canonicalClientTimeZone(request.clientTimeZone)
    if (request.clientTimeZone !== undefined && clientTimeZone === undefined) {
      throw new RemoteError(
        'session/invalid-time-zone',
        'clientTimeZone must be UTC or a valid IANA Area/Location name',
        { value: request.clientTimeZone },
      )
    }
    // The caller is recorded only when it is not the owner, so owner messages keep their exact source.
    const principal = principalOf(this.ctx.invocation)
    if (principal !== undefined && String(principal.kind) === 'aya-user') {
      const accepted = await this.ctx.waterfall('aya-public/signed-prompt', principal, request, async (selection?: ModelSelection) => {
        if (selection !== undefined) {
          signal.throwIfAborted()
          await this.commands.selectModel({ sessionId: request.sessionId, ...selection }, false)
        }
        const found = await this.agents.resolveAgent(request.sessionId)
        if ('error' in found) throw found.error
        return found.agent.model.current()
      }, () => this.signedAttachments(request, signal), signal, () => Promise.resolve(undefined))
      if (accepted !== undefined) return accepted
      if (!await this.ctx.waterfall('aya-public/prompt', principal, request, signal, () => Promise.resolve(false))) throw new RemoteError('gateway/bad-request', 'Public prompt unavailable', {})
    }
    const source: MessageSource = {
      kind: request.content.length === 0 ? 'retry' : 'user',
      rpcId: request.requestId,
      ...(clientTimeZone === undefined ? {} : { clientTimeZone }),
      ...(principal === undefined ? {} : { principal }),
    }
    return this.commands.prompt(request, source)
  }

  private async signedAttachments(request: SessionPromptRequest, signal: AbortSignal): Promise<readonly { fileName: string; base64: string }[]> {
    const ids = [...new Set(request.content.flatMap(part => part.type === 'file' ? [part.receiptId] : []))]
    if (ids.length === 0) return []
    const invalid = () => new RemoteError('session/attachment-invalid', 'Invalid file for this session.', { reason: 'FILE_NOT_STAGED' })
    if (ids.length > 4) throw invalid()
    const found = await this.agents.resolveAgent(request.sessionId)
    if ('error' in found) throw found.error
    let total = 0
    return Promise.all(ids.map(async (receiptId: FileUploadReceiptId) => {
      const staged = this.ctx.fileUploads.resolve(found.agent, receiptId)
      if (staged === undefined) throw invalid()
      const ref = staged.attachment
      if (ref.bytes < 1 || ref.bytes > 2 * 1024 * 1024 || (total += ref.bytes) > 4 * 1024 * 1024) throw invalid()
      signal.throwIfAborted()
      if (staged.type === 'image') {
        const { data } = await this.ctx.attachments.readImage(staged.attachment, signal)
        const extension = staged.attachment.mediaType.split('/')[1]
        return { fileName: 'image-' + receiptId + '.' + extension, base64: Buffer.from(data).toString('base64') }
      }
      const chunks: Uint8Array[] = []
      let size = 0
      for await (const chunk of this.ctx.attachments.readFileStream(staged.attachment, signal)) {
        size += chunk.byteLength
        if (size > ref.bytes) throw invalid()
        chunks.push(chunk)
      }
      if (size !== ref.bytes) throw invalid()
      return { fileName: staged.attachment.name, base64: Buffer.concat(chunks).toString('base64') }
    }))
  }

  /**
   * Read one image from the attachment store after gateway authorization.
   * @param request - image reference and gateway permission scope; Session existence is not checked.
   * @returns the durable attachment reference and base64-encoded bytes.
   */
  @Remote('attachment')
  attachment(request: SessionAttachmentRequest): Promise<SessionAttachmentValue> {
    return this.commands.attachment(request)
  }

  /**
   * Mutate one still-pending queue occurrence, resuming a cold Agent first.
   * @param request - Session, queue item, and requested mutation.
   * @returns acknowledgement that the queue mutation was applied.
   */
  @Remote('updateQueue')
  updateQueue(request: SessionUpdateQueueRequest): Promise<SessionUpdateQueueValue> {
    return this.commands.updateQueue(request)
  }

  /**
   * Cancel one active Agent turn without dropping its pending inbox.
   * @param request - Session whose active Agent turn is cancelled.
   * @returns acknowledgement that cancellation was requested.
   */
  @Remote('cancel')
  async cancel(request: SessionCancelRequest): Promise<SessionCancelValue> {
    const principal = principalOf(this.ctx.invocation)
    if (principal !== undefined && String(principal.kind) === 'aya-user') {
      const accepted = await this.ctx.waterfall('aya-public/signed-cancel', principal, request, () => Promise.resolve(undefined))
      if (accepted !== undefined) return accepted
    }
    return this.commands.cancel(request)
  }

  /**
   * Read one cold-safe, message-aligned Session history page.
   * @deprecated Use `events`; this entry point remains for existing Web callers.
   * @param request - durable address, optional fixed cut, backward cursor, and page budget.
   * @param signal - cancellation for persistence reads.
   * @returns one chronological page with its inclusive cursor; an omitted `throughSeq` selects the observed log end.
   */
  @Remote('page')
  page(request: SessionPageRequest, signal: AbortSignal): Promise<SessionEventsPage> {
    return this.readHistory(request, signal)
  }

  /**
   * Read one cold-safe, message-aligned Session history page.
   * @param request - durable address, optional fixed cut, backward cursor, and page budget.
   * @param signal - cancellation for persistence reads.
   * @returns one chronological page with its inclusive cursor.
   */
  @Remote
  events(request: SessionPageRequest, signal: AbortSignal): Promise<SessionEventsPage> {
    return this.readHistory(request, signal)
  }

  /**
   * Subscribe to Session events without reading a snapshot.
   * @param request - Session address.
   * @param signal - subscription cancellation.
   * @returns readiness and subsequent events, without a snapshot.
   */
  @Remote({ mode: 'stream' })
  async *observeEvent(request: SessionObserveEventRequest, signal: AbortSignal): AsyncIterable<SessionEventFrame> {
    const source = await this.signedFollow(request, signal)
    if (source === undefined) {
      yield* this.historyController.observeEvent(request, signal)
      return
    }
    for await (const frame of source) {
      if (frame.type === 'snapshot') yield { type: 'ready' }
      if (frame.type === 'event') yield frame
    }
  }

  /**
   * Subscribe to Session projection changes.
   * @param request - target Session.
   * @param signal - subscription cancellation.
   * @returns readiness followed by one projection change frame per committed event.
   */
  @Remote({ mode: 'stream' })
  observeProjections(request: SessionProjectionsRequest, signal: AbortSignal): AsyncIterable<SessionProjectionFrame> {
    return this.historyController.observeProjections(request, signal)
  }

  /**
   * Read passive Session state.
   * @param request - target Session.
   * @param signal - read cancellation.
   * @returns current passive state.
   */
  @Remote
  state(request: SessionStateRequest, signal: AbortSignal): Promise<SessionState> {
    return this.stateController.state(request, signal)
  }

  /**
   * Subscribe to complete Session state replacements.
   * @param request - target Session.
   * @param signal - subscription cancellation.
   * @returns complete passive state replacements.
   */
  @Remote({ mode: 'stream' })
  observeState(request: SessionStateRequest, signal: AbortSignal): AsyncIterable<SessionState> {
    return this.stateController.observeState(request, signal)
  }

  /**
   * Wait for Session quiescence or pending input with bounded assistant output.
   * @param request - Session, wait bounds and output window.
   * @param signal - caller cancellation.
   * @returns stopping state and bounded assistant output.
   */
  @Remote
  wait(request: SessionWaitRequest, signal: AbortSignal): Promise<SessionWaitValue> {
    return this.stateController.wait(request, signal)
  }

  /**
   * Follow one Session log from its opening or resume cursor.
   * @param request - durable address and last committed sequence already held by the caller.
   * @param signal - cancellation owned by the Remote stream carrier.
   * @returns a complete opening snapshot followed by gap-free durable event
   *   frames and optional cursorless assistant-stream frames.
   */
  @Remote({ mode: 'stream' })
  async *follow(request: SessionFollowRequest, signal: AbortSignal): AsyncIterable<SessionFollowFrame> {
    const source = await this.signedFollow(request, signal)
    if (source === undefined) {
      yield* this.webController.follow(request, signal)
      return
    }
    const spec = resolveHistoryRequest(request)
    for await (const frame of source) {
      yield frame.type === 'snapshot' ? { ...frame, ...pagePresentation(frame, spec) } : frame
    }
  }

  private async readHistory(request: SessionPageRequest, signal: AbortSignal): Promise<SessionEventsPage> {
    const source = await this.signedFollow({ address: request.address }, signal)
    if (source === undefined) return this.historyController.events(request, signal)
    const spec = resolveHistoryRequest(request)
    for await (const frame of source) {
      if (frame.type === 'snapshot') return pagePresentation(frame, spec)
    }
    return rejectNotFound(request.address)
  }

  private async signedFollow(request: SessionFollowRequest, signal: AbortSignal): Promise<AsyncIterable<SessionFollowFrame> | undefined> {
    const principal = principalOf(this.ctx.invocation)
    if (principal === undefined || String(principal.kind) !== 'aya-user') return undefined
    return this.ctx.waterfall('aya-public/signed-follow', principal, request,
      () => this.webController.follow({ ...request, activate: false }, signal), signal, () => Promise.resolve(undefined))
  }

  /**
   * Read exact projections, returning cached hints only when migration is required.
   * @param request - Session whose current values are required.
   * @param signal - cancellation for the Session read.
   * @returns a sequenced baseline, cached hints when migration is deferred, or null when absent.
   */
  @Remote('projections')
  projections(request: SessionProjectionsRequest, signal: AbortSignal): Promise<SessionProjectionsValue> {
    return this.historyController.projections(request, signal)
  }

  /**
   * Stream a complete live-control baseline followed by replacement frames.
   * @param signal - cancellation owned by the Remote stream carrier.
   * @returns one complete baseline followed by live replacement frames.
   */
  @Remote({ mode: 'stream' })
  async *control(signal: AbortSignal): AsyncIterable<SessionControlFrame> {
    for await (const frame of this.controlState.control(signal)) {
      switch (frame.type) {
        case 'baseline': {
          const projections = Object.fromEntries(Object.entries(frame.value.projections)
            .filter(([sessionId]) => this.ctx.remoteAccess.allows({ kind: 'session', id: sessionId as SessionId })))
          yield { type: 'baseline', value: { ...frame.value, projections } }
          break
        }
        case 'projection':
          if (this.ctx.remoteAccess.allows({ kind: 'session', id: frame.sessionId })) yield frame
          break
        /* v8 ignore next -- closed control-frame union. */
        default:
          assertNever(frame)
      }
    }
  }
}

export default SessionController
