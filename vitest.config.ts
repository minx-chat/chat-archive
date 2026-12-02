import { configDefaults, defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['src', 'extension'].flatMap(directory =>
      configDefaults.include.map(pattern => directory + '/' + pattern)
    ),
  },
})
