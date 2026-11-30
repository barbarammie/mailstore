import { defineConfig } from 'vitest/config'

// Services, sync and storage code is plain TypeScript with relative imports,
// so tests run in a bare Node environment without booting Nuxt.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
})
