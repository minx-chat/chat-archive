// Chrome serializes this function when it runs it in the active tab.
export async function captureCandyChat(verifyUrl) {
  const verifying = verifyUrl !== undefined
  if (verifying && (typeof verifyUrl !== 'string' || !/^https?:\/\//i.test(verifyUrl))) return false
  const scopeSelector = '#messages-list, #messages'
  const rowSelector = '[id^="message_id_"].user-message,[id^="message_id_"].user-response,[id^="message_"][data-message-options-target="message"]'
  const innerSelector = '[id^="message_"][data-message-options-target="message"]'
  const lifelikeSelector = ':scope > [data-lifelike--message-context-menu-target~="anchor"]'
  const roleSelector = '.user-response,.user-message,[data-message-options-target="messageBubbleContainer"][data-message-role]'
  const slotSelector = '.premium-photo.relative'
  const vaultSelector = '[id^="creator_vault_offer_"]'
  const videoPlayer = '[data-controller~="chat-video-player"]'
  const voicePlayer = '[data-controller~="lifelike--voice-note-player"]'
  const panels = 'dialog,[role="dialog"],[role="alertdialog"],menu,[role="menu"],[role="menuitem"],[role="toolbar"],[data-lifelike--message-context-menu-target~="menu"],[data-messages--lifelike--reaction-picker-target~="picker"]'
  const controls = panels + ',' + videoPlayer + ',' + voicePlayer + ',button,[role="button"],time,svg,style,script,template,noscript,input,select,textarea,nav,video,audio,[id^="voice_button_message_"]'
  const result = {
    title: 'Candy.ai chat', solo: false, turns: [],
    diagnostics: { renderedTurns: 0, skippedRows: 0, photoSlots: 0 },
  }
  const unavailable = errorCode => verifying ? false : { ...result, errorCode }
  const captureLimit = { errorCode: 'capture-limit' }
  const maxSnapshotBytes = 32 * 1024 * 1024
  let remainingText = maxSnapshotBytes
  let snapshotBytes = 0
  let exceeded = false
  const visibility = new WeakMap()
  const styles = new WeakMap()
  function styleOf(el) {
    if (!styles.has(el)) styles.set(el, getComputedStyle(el))
    return styles.get(el)
  }

  function intersects(a, b) {
    const first = a.getBoundingClientRect(), second = b.getBoundingClientRect()
    return first.right > second.left && first.left < second.right &&
      first.bottom > second.top && first.top < second.bottom
  }

  function insideControl(el, selector, row) {
    const control = el.closest(selector)
    return control && row.contains(control)
  }

  function visible(el) {
    if (!el) return false
    if (!visibility.has(el)) visibility.set(el, isRendered(el))
    return visibility.get(el)
  }

  function isRendered(el) {
    if (!el || el.closest('[hidden],[inert],[aria-hidden="true"]') ||
        !el.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true })) return false
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return false
    for (let parent = el; parent; parent = parent.parentElement) {
      const style = styleOf(parent)
      if (Number(style.opacity) < 0.1 || style.contentVisibility === 'hidden' ||
          style.clip !== 'auto' || style.clipPath === 'inset(50%)') return false
      // A display:contents wrapper has no box and cannot clip its descendants by overflow.
      if (style.display !== 'contents' && style.overflowY === 'hidden' && parent.getBoundingClientRect().height === 0) return false
    }
    return true
  }

  function obscured(el) {
    for (let parent = el; parent; parent = parent.parentElement) {
      const style = styleOf(parent)
      if (/blur\((?!0(?:px)?\))|(?:opacity|brightness|contrast)\(0(?:%|\.0+)?\)/.test(style.filter) || style.maskImage !== 'none' ||
          parent.matches('[data-locked="true"],[data-state="locked"],.locked,.covered,[aria-label^="Locked " i]')) return true
    }
    return false
  }

  function covered(element, row) {
    const rect = element.getBoundingClientRect()
    const x = rect.left + rect.width / 2
    const y = rect.top + rect.height / 2
    for (let branch = element; branch && branch !== row; branch = branch.parentElement) {
      for (const sibling of branch.parentElement.children) {
        if (sibling === branch || !visible(sibling)) continue
        const area = sibling.getBoundingClientRect()
        if (x >= area.left && x < area.right && y >= area.top && y < area.bottom &&
            (styleOf(sibling).position !== 'static' || styleOf(sibling).backdropFilter !== 'none')) return true
      }
    }
    if (x >= 0 && y >= 0 && x < innerWidth && y < innerHeight) {
      const front = document.elementFromPoint(x, y)
      if (front && !element.contains(front) && !front.contains(element)) return true
    }
    return false
  }

  // innerText alone would retain opacity-zero descendants. Read text nodes
  // only inside rendered message paragraphs and keep visible line breaks.
  function renderedText(el) {
    const parts = []
    function collect(node) {
      if (exceeded) return
      if (node.nodeType === Node.TEXT_NODE) {
        if (node.length > remainingText) { exceeded = true; return }
        remainingText -= node.length
        parts.push(node.nodeValue)
        return
      }
      if (!(node instanceof Element) || node.matches(controls)) return
      if (node.tagName === 'BR') {
        if (!node.closest('[hidden],[inert],[aria-hidden="true"]')) parts.push('\n')
        return
      }
      if (!visible(node) || obscured(node) || !intersects(node, el)) return
      for (const child of node.childNodes) {
        collect(child)
        if (exceeded) break
      }
    }
    collect(el)
    return exceeded ? '' : parts.join('').replace(/[^\S\n]+/g, ' ').trim()
  }

  function clipped(el) {
    const style = styleOf(el)
    return parseInt(style.webkitLineClamp, 10) > 0 ||
      (style.overflowX !== 'visible' && el.scrollWidth > el.clientWidth + 1) ||
      (style.overflowY !== 'visible' && el.scrollHeight > el.clientHeight + 1)
  }

  function expandedTranscript(player, row) {
    const toggles = [...player.querySelectorAll('button[data-action*="toggleTranscript"][aria-expanded="true"]')]
      .filter(button => button.closest(voicePlayer) === player && visible(button) && !obscured(button))
    if (toggles.length !== 1) return ''
    const texts = [...player.querySelectorAll('p[id^="voice-note-transcript-"]')].filter(p =>
      p.closest(voicePlayer) === player && visible(p) && !obscured(p) && intersects(p, player) && !covered(p, row))
    if (texts.length !== 1) return ''
    const p = texts[0]
    const ids = toggles[0].getAttribute('aria-controls')
    if (ids && !ids.trim().split(/\s+/).some(id => {
      const panel = document.getElementById(id)
      return panel && player.contains(panel) && panel.contains(p)
    })) return ''
    // A clamped preview still holds the entire transcript in its text nodes.
    // Check the layout before reading it, even if the toggle says expanded.
    for (let el = p; el && el !== row.parentElement; el = el.parentElement) if (clipped(el)) return ''
    if ([...p.querySelectorAll('*')].some(el => visible(el) && clipped(el))) return ''
    return renderedText(p)
  }

  function playerMarker(player, row) {
    if (insideControl(player, panels, row) || player.closest(vaultSelector) || !visible(player) ||
        obscured(player) || !intersects(player, row) || covered(player, row)) return ''
    if (player.matches(videoPlayer)) {
      const video = [...player.querySelectorAll('video')].some(el => el.closest(videoPlayer) === player &&
        visible(el) && !obscured(el) && intersects(el, player) && !insideControl(el, panels, row))
      return video ? '[Video]' : ''
    }
    if (![...player.querySelectorAll('audio')].some(el => el.closest(voicePlayer) === player)) return ''
    const transcript = expandedTranscript(player, row)
    return transcript ? '[Voice note]\n' + transcript : '[Voice note]'
  }

  function photoRefs(content, row, lifelike, hasUnlockButton) {
    const photos = []
    const slot = lifelike ? slotSelector + '[data-message-scroll-target~="premiumPhoto"]' : slotSelector
    function add(url) {
      if (verifying && url !== verifyUrl) return
      if (!verifying && result.diagnostics.photoSlots + photos.length >= 1_000) exceeded = true
      else photos.push({ url })
    }
    for (const el of content.querySelectorAll(slot + ',' + vaultSelector)) {
      if (insideControl(el, panels, row) || !visible(el) || !intersects(el, row)) continue
      if (el.matches(vaultSelector)) {
        // Some locked cards show a label without a photo container. The
        // type must be visible; a video or an unspecified offer is no photo.
        if (![...el.querySelectorAll(slot)].some(visible) &&
            /\b(?:photo|image)\b/i.test(el.getAttribute('aria-label') || '') &&
            /\block(?:ed)?\b|\bunlock\b/i.test(el.getAttribute('aria-label') || '')) add(null)
        if (exceeded) break
        continue
      }
      // There is no independently verified unlocked state for a vault offer.
      // Never inspect a vault image's source, even when a thumbnail renders.
      let url = null
      if (!hasUnlockButton && !el.closest(vaultSelector) && !obscured(el)) {
        const candidates = [...el.querySelectorAll(':scope > img')].filter(img => visible(img) && !obscured(img) && intersects(img, el))
        const img = candidates.length === 1 ? candidates[0] : null
        if (img && !covered(img, row) && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
          // currentSrc is already absolute and normalized by the browser.
          const current = img.currentSrc
          if (/^https?:\/\//i.test(current) && (current.startsWith(location.origin + '/') ||
              current.startsWith('https://cdn.candy.ai/') || current.startsWith('https://private-cdn.candy.ai/'))) url = current
        }
      }
      add(url)
      if (exceeded || (verifying && photos.length)) break
    }
    return photos
  }

  const scopes = [...document.querySelectorAll(scopeSelector)]
  const scope = scopes.filter(visible)
    .sort((a, b) => Number(b.id === 'messages-list') - Number(a.id === 'messages-list'))[0]
  if ([...document.querySelectorAll('dialog:modal,[aria-modal="true"]')].some(dialog =>
    visible(dialog) && (scope ? !dialog.contains(scope) : scopes.every(candidate => !dialog.contains(candidate))))) {
    return unavailable('chat-obstructed')
  }
  if (!scope) return unavailable('chat-not-rendered')
  let name = ''
  if (!verifying) {
    for (const header of document.querySelectorAll('[id^="conversation-name-header-"],[data-testid="chat-title"]')) {
      const panel = header.closest(panels)
      if (visible(header) && (!panel || panel.contains(scope)) && (name = renderedText(header))) break
    }
  }
  if (exceeded) return captureLimit
  if (name) result.title = name
  if (!verifying) snapshotBytes = new Blob([JSON.stringify(result.title)]).size
  const group = name.includes(',')
  const speakers = new Set()
  const seenIds = new Set()
  const rows = [...scope.querySelectorAll(rowSelector)].filter(row => {
    const outer = row.parentElement?.closest(rowSelector)
    // A rendered, covered row can identify a photo position. Its text and
    // its image URL are checked separately before either is read.
    return (!outer || !scope.contains(outer)) && /^message_(?:id_)?\d*$/.test(row.id) && visible(row)
  })
  if (!rows.length) return unavailable('no-messages')
  // Normal flow and reverse-flex layouts both read from the top down.
  rows.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)
  for (const row of rows) {
    const owner = row.closest(roleSelector)
    const assistant = owner?.matches('.user-response,[data-message-role="assistant"]')
    const user = owner?.matches('.user-message,[data-message-role="user"]')
    if (!owner || !scope.contains(owner) || !!assistant === !!user) {
      result.diagnostics.skippedRows++
      continue
    }
    const id = row.id.match(/(\d+)$/)?.[1]
    if (id && seenIds.has(id)) continue
    if (id) seenIds.add(id)
    // Paid Lifelike rows have one direct bubble for either role. The user's
    // bubble has no message ID; adjacent row children are menus and dialogs.
    const anchors = row.querySelectorAll(lifelikeSelector)
    const lifelike = anchors.length > 0
    const bubbles = lifelike ? [...anchors].filter(visible) : []
    if (lifelike && bubbles.length !== 1) {
      result.diagnostics.skippedRows++
      continue
    }
    const inner = lifelike ? bubbles[0] : row.matches(innerSelector) ? row : [...row.querySelectorAll(innerSelector)].find(visible)
    const alternative = !lifelike && [...(inner || row).querySelectorAll('[data-messages--message-alternative-target="content"]')].find(visible)
    const content = alternative || inner || row
    const hasUnlockButton = [...(lifelike ? content : row).querySelectorAll('button,[role="button"]')].some(button =>
      !button.matches('[data-action*="toggleTranscript"]') && !insideControl(button, panels, row) && visible(button) &&
      /\bunlock\b/i.test(button.innerText || button.getAttribute('aria-label') || ''))
    const photos = photoRefs(content, row, lifelike, hasUnlockButton)
    if (exceeded) return captureLimit
    if (verifying) {
      if (photos.some(photo => photo.url === verifyUrl)) return true
      continue
    }
    const playerSelector = videoPlayer + ',' + voicePlayer
    const candidates = [...content.querySelectorAll(lifelike ? '.font-roboto > p,' + playerSelector : 'p')]
    if (lifelike && content.matches(playerSelector)) candidates.unshift(content)
    const blocks = []
    for (const el of candidates) {
      let block
      if (lifelike && el.matches(playerSelector)) {
        if (!hasUnlockButton) block = playerMarker(el, row)
      } else if (!el.matches('p[id^="voice-note-transcript-"]') && !insideControl(el, controls, row) &&
                 visible(el) && !obscured(el) && intersects(el, row) &&
                 (!el.closest(vaultSelector) || !covered(el, row))) {
        block = renderedText(el)
      }
      if (block) blocks.push(block)
      if (exceeded) return captureLimit
    }
    const text = candidates.length ? blocks.join('\n\n') :
      alternative && !alternative.closest(vaultSelector) && !alternative.querySelector(vaultSelector) ? renderedText(alternative) : ''
    if (exceeded) return captureLimit
    if (!text && !photos.length) {
      result.diagnostics.skippedRows++
      continue
    }
    const role = assistant ? 'assistant' : 'user'
    speakers.add(role)
    const turn = { role, name: assistant ? (group || !name ? 'Character' : name) : 'You', text, photos }
    if (result.turns.length >= 5_000) return captureLimit
    snapshotBytes += new Blob([JSON.stringify(turn)]).size
    if (snapshotBytes > maxSnapshotBytes) return captureLimit
    result.turns.push(turn)
    result.diagnostics.photoSlots += photos.length
  }
  result.diagnostics.renderedTurns = result.turns.length
  result.solo = !!name && !group && speakers.size === 2 && result.diagnostics.skippedRows === 0
  if (!result.turns.length) return unavailable('unsupported-messages')
  return verifying ? false : result
}
