const discussionError = (code, message) => Object.assign(new Error(message), { code })

/** Use the host's recent-workspace ordering without reusing its cached blank Session. */
function discussionWorkspace(ctx) {
  const workspaces = ctx.workspaces?.list.getSnapshot()
  const sessions = ctx.sessions?.list?.getSnapshot()
  if (workspaces?.phase !== 'ready' || sessions?.phase !== 'ready') throw discussionError('workspace-not-ready', 'Workspaces are not ready. Open a DSH workspace and try Discuss again.')
  let selected, selectedTime = -Infinity
  for (const workspace of workspaces.items) {
    let latest = -Infinity
    for (const id of workspace.sessionIds) {
      const session = sessions.byId[id]
      if (session) latest = Math.max(latest, session.updatedAt)
    }
    if (latest === -Infinity) latest = Date.parse(workspace.createdAt)
    if (!selected || latest > selectedTime) { selected = workspace.workspaceId; selectedTime = latest }
  }
  if (!selected) throw discussionError('no-workspace', 'Choose a workspace in DSH before starting a discussion.')
  return selected
}

function pinnedDirectory(workspaces, id) {
  const list = workspaces.list.getSnapshot()
  if (list.phase === 'ready' && list.state === 'idle') return list.items.find(row => row.workspaceId === id)?.path
}

const unavailable = () => discussionError('workspace-unavailable', 'Choose another discussion workspace in Miniflux settings.')

/** Create a separate Session and initialize its owned editor model. */
export function createDiscuss(ctx, { api, isScopeCurrent = () => true } = {}) {
  const scope = api?.scope
  let pending = false
  return async function discuss(article, { prompt, isCurrent = () => true, isArticleCurrent = () => true, signal } = {}) {
    if (pending) throw discussionError('busy', 'A discussion is already being prepared.')
    if (typeof prompt !== 'string' || !prompt.trim()) throw discussionError('context-unavailable', 'Article context is unavailable.')
    if (!ctx.sessions?.create || !ctx.sessions?.retain || !ctx.conversation?.input?.requestDraftInitialization || !ctx.uiWorkspace?.openSession) {
      throw discussionError('unsupported-host', 'This DSH version cannot prepare a discussion draft.')
    }
    const generation = ctx.connection?.generation?.getSnapshot()
    const navigation = ctx.layout.beginNavigation()
    const current = () => !signal?.aborted && !navigation.aborted && isCurrent() && isScopeCurrent() &&
      ctx.connection?.generation?.getSnapshot() === generation
    const check = () => { if (!current() || !isArticleCurrent()) throw discussionError('cancelled', 'Discussion cancelled because the connection or selection changed.') }
    let reference
    pending = true
    try {
      check()
      if (!scope || scope === 'unconfigured') throw discussionError('workspace-settings-failed', 'The article account is unavailable.')
      let accountEpoch
      const readWorkspace = async () => {
        const settings = await api.request('/configuration').catch(() => null)
        if (settings?.account_scope !== scope || !Number.isSafeInteger(settings.account_epoch) ||
          typeof settings.discussionWorkspaceId !== 'string') {
          throw discussionError('workspace-settings-failed', 'Could not verify the discussion workspace.')
        }
        accountEpoch ??= settings.account_epoch
        if (accountEpoch !== settings.account_epoch) throw discussionError('cancelled', 'The article account changed.')
        return settings.discussionWorkspaceId
      }
      const pinned = await readWorkspace()
      check()
      const path = pinned && pinnedDirectory(ctx.workspaces, pinned)
      const checkTarget = (id = pinned) => {
        check()
        if (id !== pinned) throw unavailable()
        if (pinned && (pinnedDirectory(ctx.workspaces, pinned) !== path ||
          ctx.workspaces.unavailableDirectories.getSnapshot().has(path))) throw unavailable()
      }
      if (pinned) {
        if (!path) throw unavailable()
        const checked = await ctx.workspaces.checkResources([{ kind: 'dir', path }]).catch(() => false)
        checkTarget()
        if (!checked) throw unavailable()
        // DSH directory checks and editor preparation can each outlast an account change.
        checkTarget(await readWorkspace())
      }
      const workspaceId = pinned || discussionWorkspace(ctx)
      // No sessionId: never reuse DSH's cached blank or an existing draft.
      // An ungrouped Session has a gated composer even when its editor model is ready.
      const sessionId = await ctx.sessions.create({ workspaceId }).catch(error => {
        if (pinned && error?.rpcError?.code === 'workspace/not-found') throw unavailable()
        throw error
      })
      check()
      reference = ctx.sessions.retain(sessionId, { source: 'controllerOperation', signal: navigation })
      const binding = await reference.ready
      checkTarget()
      checkTarget(await readWorkspace())
      if (binding !== reference.binding || ctx.sessions.binding(sessionId) !== binding) throw discussionError('open-failed', 'The new chat is no longer available.')
      // The public input facade creates the actual editor model before React mounts.
      // Keeping a pre-existing draft is atomic; no DOM probing or clipboard fallback.
      const input = ctx.conversation.input.for(binding.ctx)
      const before = input.state.getSnapshot()
      if (before.draft || before.attachmentIds.length) throw discussionError('draft-not-empty', 'The new chat already contains a draft.')
      if (before.phase !== 'plain') throw discussionError('composer-not-ready', 'The new chat editor is not ready for a draft.')
      check()
      const result = ctx.conversation.input.requestDraftInitialization(binding, { prompt, whenDraftExists: 'keep' })
      if (result !== 'applied') throw discussionError('composer-not-ready', 'The new chat could not accept the discussion draft.')
      if (input.state.getSnapshot().draft !== prompt) throw discussionError('insert-unknown', 'The discussion draft could not be verified.')
      // openSession synchronously retains this generation before our reference releases.
      try { ctx.uiWorkspace.openSession(sessionId) } catch {
        throw discussionError('open-failed', 'The new chat could not be opened.')
      }
      input.focus()
      return { status: 'prepared', sessionId }
    } finally {
      reference?.release()
      pending = false
    }
  }
}
