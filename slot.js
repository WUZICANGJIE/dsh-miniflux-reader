// DSH supplies these public modules from its own profile. They don't exist on 0.3.
const api = await import('@deepseek-ai/dsh-auxiliary-model/slot').catch(error => {
  if (error.code !== 'ERR_MODULE_NOT_FOUND' || !error.message.includes("'@deepseek-ai/dsh-auxiliary-model'")) throw error
})
export const name = 'miniflux-summary-slot'
export const Config = api?.Config

export function apply(ctx, config) {
  if (!api) return
  ctx.provide('minifluxSummaryPreference', {
    namespace: ctx.fiber.entry?.options.id,
    read: () => ({ model: config.model.get(), reasoningEffort: config.reasoningEffort.get() }),
  })
  ctx.inject(['settings'], child => {
    child.effect(() => child.settings.configure({ auto: false }, ctx.fiber))
  })
}
