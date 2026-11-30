export default defineNuxtConfig({
  modules: ['@nuxt/ui', '@nuxt/eslint'],

  // Private single-user tool: render in the browser only (dates in the viewer's timezone,
  // no hydration mismatches, layout that depends on screen size)
  ssr: false,

  devtools: { enabled: true },

  css: ['~/assets/css/main.css'],

  runtimeConfig: {
    // Everything below is overridable with NUXT_* environment variables (see .env.example)
    dataDir: './data',
    // 32+ character secret used to encrypt Gmail refresh tokens at rest
    secretKey: '',
    // Google Cloud OAuth client (Desktop or Web type)
    googleClientId: '',
    googleClientSecret: '',
    // Public URL of this app, used to build the OAuth redirect URI
    baseUrl: 'http://localhost:3000',
    // Background sync interval in minutes, 0 disables it
    syncIntervalMinutes: 15,
    // Days between automatic reconciles (full id comparison with Gmail)
    reconcileDays: 7,
    // Optional Basic Auth: NUXT_BASIC_AUTH_USER / NUXT_BASIC_AUTH_PASSWORD
    basicAuthUser: '',
    basicAuthPassword: '',
  },

  compatibilityDate: '2026-11-01',

  nitro: {
    // Native module: keep it external so the bundled server loads it from node_modules
    externals: { external: ['better-sqlite3'] },
  },

  typescript: { strict: true },

  eslint: {
    config: { stylistic: true },
  },
})
