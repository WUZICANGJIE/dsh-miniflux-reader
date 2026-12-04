// Direct service callers authenticate synthetic article input just like the HTTP adapter.
import { createHash } from 'node:crypto'
import { createMinifluxService } from '../../src/server/service.js'

const baseUrl = 'https://summary-fixture.test'
const token = 'synthetic-miniflux-token'
export const summaryScope = { accountScope: createHash('sha256').update(['default', baseUrl, token].join('\0')).digest('hex') }
export function summaryService(config, dependencies = {}) {
  return createMinifluxService({ baseUrl, ...config }, {
    fetchImpl: () => { throw new Error('Unexpected network request in summary fixture') },
    ...dependencies, env: { ...dependencies.env, MINIFLUX_API_KEY: token },
    ...(dependencies.resolveCredential && { resolveCredential: ref => ref === 'MINIFLUX_API_KEY' ? { value: token } : dependencies.resolveCredential(ref) }),
  })
}
