export function publishStoreLink(html, publicItemId) {
  if (!/^[a-p]{32}$/.test(publicItemId)) throw new Error('CWS_PUBLIC_ITEM_ID must be a public Chrome Web Store item ID.')
  if (!html.includes('<!-- store-install-action -->') || !html.includes('<!-- store-install-instructions -->')) {
    throw new Error('Missing Chrome Web Store link placement in the installation guide.')
  }
  const url = 'https://chromewebstore.google.com/detail/' + publicItemId
  return html
    .replace('<a class="primary" href="../candy-chat-saver.zip"', '<a href="../candy-chat-saver.zip"')
    .replace('<!-- store-install-action -->', `<a class="primary" href="${url}">Get it on the Chrome Web Store</a>`)
    .replace('<!-- store-install-instructions -->', `<p>In Chrome, open <a href="${url}">Candy Chat Saver in the Chrome Web Store</a> and choose <strong>Add to Chrome</strong>. To install from the ZIP instead, follow the steps below.</p>`)
}
