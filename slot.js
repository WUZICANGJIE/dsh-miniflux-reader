// DSH supplies these public modules from its own profile. They don't exist on 0.3.
const api = await import('@deepseek-ai/dsh-auxiliary-model').catch(error => {
  if (error.code !== 'ERR_MODULE_NOT_FOUND' || !error.message.includes("'@deepseek-ai/dsh-auxiliary-model'")) throw error
})
export const name = 'miniflux-summary-slot'
export const Config = api && (await import('@deepseek-ai/dsh-auxiliary-model/slot')).Config

// An absent binding means 0.3. A binding with no active registration means
// 0.4 must stop: resolve() alone would silently use the primary model.
export function bindSummarySlot(ctx, mode, AuxiliaryModel = api?.AuxiliaryModel) {
  if (!AuxiliaryModel) return
  const id = 'miniflux-summary'
  const slot = AuxiliaryModel.bindSlot(ctx, {
    id, label: { en: 'Article summary', zh: '文章摘要' },
    defaultModel: 'primary', defaultEffort: 'lowest',
  })
  let resolve
  ctx.inject(['auxiliaryModel', 'minifluxSummaryPreference'], child => {
    child.effect(() => {
      // Preserve the trial's shared route until explicit adoption. Never write
      // the user's task row or inherit its effort into the old selection.
      const unregister = child.auxiliaryModel.registerPreference(id, () =>
        mode() === 'auxiliary' ? { model: 'auxiliary' } : child.minifluxSummaryPreference.read())
      resolve = (primary, signal) => slot.resolve(primary, signal)
      return () => { resolve = undefined; unregister() }
    })
  })
  return () => {
    if (!ctx.get('auxiliaryModel') || ctx.get('minifluxSummaryPreference')?.namespace !== `auxiliary-model-${id}`) return
    return resolve
  }
}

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
