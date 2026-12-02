import { parseCard } from './card'
import { processSource, type SourceRequest } from './registry'

self.addEventListener('message', async (event: MessageEvent<SourceRequest | { card: File }>) => {
  const request = event.data
  try {
    const result = 'card' in request ? await parseCard(request.card) : await processSource(request)
    self.postMessage({ result })
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : 'This local file could not be read.' })
  }
})
