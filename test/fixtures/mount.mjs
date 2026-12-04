/**
 * Mount a React element with the REAL `react-dom/client` on the fake DOM (fixtures/dom.mjs).
 * The DOM module is imported first on purpose: React checks for a DOM when it loads.
 */
import { installDom } from './dom.mjs'
import { act } from 'react'
import { createRoot } from 'react-dom/client'

installDom()

export async function mount(element) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  await act(async () => {
    root.render(element)
  })
  return {
    container,
    root,
    $: selector => container.querySelector(selector),
    $$: selector => container.querySelectorAll(selector),
    async unmount() {
      await act(async () => {
        root.unmount()
      })
      container.parentNode && container.parentNode.removeChild(container)
    }
  }
}

/** Run *fn* (sync or async) inside act and let effects/microtasks settle. */
export async function settle(fn) {
  let result
  await act(async () => {
    result = await (fn ? fn() : undefined)
  })
  return result
}

/** Settle until *predicate* holds (bounded). */
export async function settleUntil(predicate, label = 'condition', attempts = 100) {
  for (let i = 0; i < attempts; i += 1) {
    if (predicate()) return
    await settle(() => new Promise(resolve => setTimeout(resolve, 1)))
  }
  throw new Error(`mount: timed out waiting for ${label}`)
}
