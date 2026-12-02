/** Injected by chrome.scripting into the selected Candy document. Keep all dependencies inside the function. */
export async function loadEarlierCandyMessages(runKey) {
  const rowSelector = '[id^="message_id_"].user-message,[id^="message_id_"].user-response,[data-message-options-target="message"][id^="message_"]'
  const deadline = Date.now() + 65_000
  const originalUrl = location.href
  let initialCount = 0
  function report(reason, loadedCount = 0) {
    return { reason, initialCount, loadedCount, addedCount: Math.max(0, loadedCount - initialCount) }
  }
  if (window !== window.top || location.protocol !== 'https:' || !['candy.ai','www.candy.ai'].includes(location.hostname)) {
    return report('unsupported')
  }
  if (runKey !== undefined && (typeof runKey !== 'string' || !/^[a-zA-Z0-9_-]{8,100}$/.test(runKey))) return report('unsupported')
  const lock = Symbol.for('minx-chat-archive.candy-history')
  if (globalThis[lock]) return report('busy')
  function rendered(node) {
    const style = getComputedStyle(node)
    return !node.closest('[hidden],[aria-hidden="true"]') && node.getClientRects().length > 0 &&
      style.visibility === 'visible' && style.display !== 'none' && Number(style.opacity) > 0 && !style.filter.includes('blur(')
  }
  function onScreen(node) {
    const box = node.getBoundingClientRect()
    return rendered(node) && box.width > 0 && box.height > 0 && box.right > 0 && box.left < innerWidth &&
      box.bottom > 0 && box.top < innerHeight
  }
  const lists = [...document.querySelectorAll('#messages-list,#messages')].filter(node => onScreen(node) && node.querySelector(rowSelector))
  const roots = lists.filter(node => !lists.some(other => other !== node && node.contains(other)))
  if (roots.length !== 1) return report('unsupported')
  const root = roots[0]

  function snapshot() {
    const nodes = root.querySelectorAll(rowSelector)
    // Two nested writer markers per row is common. A nested bubble must not count twice.
    if (nodes.length > 10_000) return null
    const rows = new Map()
    for (const node of nodes) {
      if (node.parentElement?.closest(rowSelector) || !rendered(node)) continue
      const id = /^message_(?:id_)?(\d+)$/.exec(node.id)?.[1]
      if (!id || rows.has(id)) return null
      rows.set(id,node)
    }
    return rows
  }
  const initial = snapshot()
  if (!initial?.size) return report('unsupported')
  initialCount = initial.size
  let viewport = root
  while (viewport && viewport !== document.body && viewport !== document.documentElement) {
    const overflow = getComputedStyle(viewport).overflowY
    if (/^(auto|scroll|overlay)$/.test(overflow) && viewport.scrollHeight > viewport.clientHeight + 2 && onScreen(viewport)) break
    viewport = viewport.parentElement
  }
  if (!viewport || viewport === document.body || viewport === document.documentElement) return report('unsupported',initialCount)

  const stream = root.parentElement
  const frame = stream?.parentElement
  const paidChat = root.id === 'messages-list' && /^message_stream_\d+$/.test(stream?.id ?? '') &&
    frame?.matches('turbo-frame#messages_turbo_frame') && frame.parentElement?.matches('div') &&
    frame.parentElement.parentElement === viewport && viewport.matches('#messages[data-controller~="conversations--scroll-to-bottom"]')
  const toggle = '[data-action~="click->reveal#toggle"]'
  let disclosureSeen = false
  function expectedSibling(sibling, child) {
    if (!rendered(sibling)) return true
    if (sibling.matches('a:empty')) {
      const size = sibling.getBoundingClientRect()
      if (size.width === 0 || size.height === 0) return true
    }
    // Candy's small disclosure is next to the message frame. A similarly named site-wide panel is unrelated.
    if (!paidChat || child !== frame || disclosureSeen || !sibling.matches('div[data-controller~="reveal"]')) return false
    if (!sibling.matches(toggle) && !sibling.querySelector(toggle)) return false
    const unrelated = 'nav,aside,main,iframe,dialog,[role="navigation"],[role="main"],[role="complementary"],[role="dialog"],#messages-list,[id^="message_stream_"],' + rowSelector
    if (sibling.matches(unrelated) || sibling.querySelector(unrelated)) return false
    disclosureSeen = true
    return true
  }
  // Reject shared scroll panels before moving them or interacting with any page controls.
  for (let child=root; child!==viewport; child=child.parentElement) {
    if ([...child.parentElement.children].some(sibling => sibling!==child && !expectedSibling(sibling,child))) {
      return report('unsupported',initialCount)
    }
  }
  const startTop = viewport.scrollTop
  const startRect = viewport.getBoundingClientRect()
  const anchor = [...initial].find(([,row]) => {
    const r = row.getBoundingClientRect()
    return r.bottom > Math.max(startRect.top,0) && r.top < Math.min(startRect.bottom,innerHeight)
  })
  if (!anchor) return report('unsupported',initialCount)
  const [anchorId, anchorNode] = anchor
  const anchorOffset = anchorNode.getBoundingClientRect().top - startRect.top
  const style = getComputedStyle(viewport)
  const reverse = style.display.includes('flex') && style.flexDirection === 'column-reverse'
  const seen = new Set(initial.keys())
  let finalCount = initialCount
  let reason = 'limit'
  let stopped
  let wake
  const events = new AbortController()
  const stop = kind => {
    if (!stopped || kind==='changed' || (stopped==='cancelled' && kind==='interrupted')) stopped=kind
    wake?.()
  }
  const run = {key:runKey, cancel:()=>stop('cancelled')}
  globalThis[lock] = run
  const intervene = event => { if (event.isTrusted) stop('interrupted') }
  for (const type of ['wheel','touchstart','pointerdown','keydown']) {
    window.addEventListener(type,intervene,{capture:true,passive:true,signal:events.signal})
  }
  for (const type of ['pagehide','popstate','hashchange']) {
    window.addEventListener(type,()=>stop('changed'),{signal:events.signal})
  }
  const stillHere = () => location.href === originalUrl && root.isConnected && viewport.isConnected && viewport.contains(root) &&
    document.getElementById(root.id) === root
  const wait = ms => new Promise(resolve => {
    const timer = setTimeout(finish,ms)
    function finish() { clearTimeout(timer); wake=undefined; resolve() }
    wake=finish
  })
  function pageLoading() {
    for (let node = root; node; node = node.parentElement) {
      if (node.matches('[aria-busy="true"],turbo-frame[busy]')) return true
      if (node === viewport) break
    }
    return false
  }

  let quietSince = 0
  let reapproachEdge = true
  try {
    for (let i=0; i<240 && Date.now()<deadline; i++) {
      if (!stillHere() || stopped === 'changed') { reason='changed'; break }
      if (stopped) { reason='interrupted'; break }
      const current = snapshot()
      if (!current) { reason='virtualized'; break }
      finalCount = current.size
      // A refresh can replace a row element without losing its message. Missing IDs can indicate recycling.
      if ([...seen].some(id => !current.has(id))) { reason='virtualized'; break }
      if (current.size !== seen.size) {
        quietSince = 0
        reapproachEdge = true
        for (const id of current.keys()) seen.add(id)
      }
      const span = viewport.scrollHeight - viewport.clientHeight
      const edge = reverse ? -span : 0
      const distance = viewport.scrollTop - edge
      if (pageLoading()) {
        quietSince = 0
      } else if (distance > 2) {
        quietSince = 0
        reapproachEdge = false
        // Overlap each screen so photos and messages can load as they come into view.
        const step = Math.max(1, viewport.clientHeight * 0.85)
        viewport.scrollTo({top:Math.max(edge,viewport.scrollTop-step),behavior:'instant'})
      } else if (reapproachEdge && span > 2) {
        // The page can add a batch while keeping the scroller at the oldest edge.
        // An edge-triggered loader needs a new approach for the next batch.
        quietSince = 0
        reapproachEdge = false
        const returnStep = Math.min(span, Math.max(3, viewport.clientHeight * 0.3))
        viewport.scrollTo({top:edge+returnStep,behavior:'instant'})
      } else {
        if (!quietSince) quietSince = performance.now()
        if (performance.now()-quietSince >= 2_500) { reason='settled'; break }
      }
      await wait(250)
    }
  } finally {
    if (!stillHere() || stopped === 'changed') {
      reason='changed'
      finalCount=0
    } else if (stopped==='interrupted') {
      reason='interrupted'
    } else {
      // Prepended messages shift numeric offsets. Return the original visible row to its original position.
      const restoredAnchor = snapshot()?.get(anchorId)
      const top = restoredAnchor
        ? viewport.scrollTop + restoredAnchor.getBoundingClientRect().top - viewport.getBoundingClientRect().top - anchorOffset
        : startTop
      viewport.scrollTo({top,behavior:'instant'})
      // A virtualized list can keep older rows while reading them, then discard them back at the original position.
      if (!stopped) await wait(350)
      if (!stillHere() || stopped==='changed') {
        reason='changed'
        finalCount=0
      } else {
        const retained = snapshot()
        finalCount = retained?.size ?? 0
        if (stopped) reason='interrupted'
        else if (!retained || [...seen].some(id=>!retained.has(id))) reason='virtualized'
      }
    }
    events.abort()
    if (globalThis[lock]===run) delete globalThis[lock]
  }
  return report(reason,finalCount)
}

/** Runs in the same extension-isolated document. Each export owns only its own scroll operation. */
export function stopEarlierCandyMessages(runKey) {
  const run=globalThis[Symbol.for('minx-chat-archive.candy-history')]
  if (typeof runKey!=='string' || !run || run.key!==runKey) return false
  run.cancel()
  return true
}
