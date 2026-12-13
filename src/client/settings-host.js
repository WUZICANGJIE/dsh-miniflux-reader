/** Session-free access to the host's model catalog and write-only credential metadata. */
export function createSettingsHost(ctx, current) {
  const ensure = () => { if (!current()) throw new Error('Connection changed') }
  return {
    async models() {
      ensure()
      // DSH 0.2 has no remote.models service; requiring it would prevent startup.
      const models = ctx.get('remote.models')
      const result = await (models ? models.catalog() : ctx.remote.session.modelCatalog())
      ensure()
      if (!result.ok) throw new Error('Model catalog unavailable')
      return result.value
    },
    async credential(ref) {
      ensure()
      const result = await ctx.remote.credentials.describe([ref])
      ensure()
      if (!result.ok || !result.value[ref]) throw new Error('Credential status unavailable')
      const { configured, writable } = result.value[ref]
      return { configured, writable }
    },
    subscribe(refresh) {
      const releases = ['llm/adapters-updated', 'llm/models-updated', 'settings/document-updated',
        'credentials/record-updated', 'credentials/reference-updated'].map(event => ctx.remote.$on(event, () => { if (current()) refresh() }))
      return () => releases.forEach(release => release())
    },
  }
}

/** Unsubmitted secrets never enter storage. Connection changes discard all draft state. */
export function createSettingsMemory() {
  let generation
  const entries = new Map()
  const operations = new Map()
  return {
    clear() { entries.clear(); operations.clear(); generation = undefined },
    dirty() { return entries.size > 0 },
    forConnection(next, surface, current) {
      if (generation !== next) { entries.clear(); operations.clear(); generation = next }
      return {
        get: ns => current() && generation === next ? entries.get(`${surface}:${ns}`) : undefined,
        pending: ns => current() && generation === next ? operations.get(`${surface}:${ns}`) : undefined,
        begin(ns, operation) { if (current() && generation === next) operations.set(`${surface}:${ns}`, operation) },
        finish(ns, operation) { if (current() && generation === next && operations.get(`${surface}:${ns}`) === operation) operations.delete(`${surface}:${ns}`) },
        set(ns, value) { if (current() && generation === next) entries.set(`${surface}:${ns}`, value) },
        delete(ns) { if (current() && generation === next) entries.delete(`${surface}:${ns}`) },
      }
    },
  }
}
