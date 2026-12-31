/** Session-free access to write-only credential metadata and live invalidations. */
export function createSettingsHost(ctx, current) {
  const ensure = () => { if (!current()) throw new Error('Connection changed') }
  return {
    workspaces: ctx.workspaces?.list,
    async credential(ref) {
      ensure()
      const result = await ctx.remote.credentials.describe([ref])
      ensure()
      if (!result.ok || !result.value[ref]) throw new Error('Credential status unavailable')
      const { configured, writable } = result.value[ref]
      return { configured, writable }
    },
    subscribe(refresh) {
      const releases = ['settings/document-updated', 'credentials/record-updated', 'credentials/reference-updated']
        .map(event => ctx.remote.$on(event, () => { if (current()) refresh() }))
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
    forConnection(next, current) {
      if (generation !== next) { entries.clear(); operations.clear(); generation = next }
      return {
        get: ns => current() && generation === next ? entries.get(ns) : undefined,
        pending: ns => current() && generation === next ? operations.get(ns) : undefined,
        begin(ns, operation) { if (current() && generation === next) operations.set(ns, operation) },
        finish(ns, operation) { if (current() && generation === next && operations.get(ns) === operation) operations.delete(ns) },
        set(ns, value) { if (current() && generation === next) entries.set(ns, value) },
        delete(ns) { if (current() && generation === next) entries.delete(ns) },
      }
    },
  }
}
