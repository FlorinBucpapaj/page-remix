import { defineConfig } from 'wxt';

/**
 * Public key that pins the extension id (gpakhcabmihkkbghcmachdookkdhgoap)
 * for unpacked builds, so the companion app can allow exactly this extension.
 * Store builds get their id from the store instead.
 */
export const EXTENSION_KEY =
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA2t/4UJsmzhkCS8E7WiVBNjhpVuegaraYLvGeMKUg4oO+mK6dKtPULbPxkeh0dFLE+SAm12mW0kB/vfsH+b0VFaDJF7vx3FDbmfSu2ZYffciPSglJBZmW3KxXfeWGRIw1mtcxBs5AYlLgG+0IP4cSvcDCdQwjP+U2o5J0Gz81kC0DtYpBXXsieGBPG4NqC8qCcrLnWpj6TLUUVAs3mFX621qnEz9wNLQ77/eXzjCHNK0gPBNYUfOWbam2GuzxYV7ud0vCEcz6wjhLYD/7altvJV4BjU2hBDcyOArKDrSqzR2lK7mgk1lkKXxCjBNyYpnqmEJJkaTA3Lh+EGj8T0GlFQIDAQAB';
export const EXTENSION_ID = 'gpakhcabmihkkbghcmachdookkdhgoap';

// See https://wxt.dev/api/config.html
export default defineConfig({
  srcDir: 'src',
  // Store packages build into their own folder, so the unpacked dev build (which
  // keeps the pinned extension id) is never replaced by one without it.
  outDir: process.env.STORE_BUILD ? '.output-store' : '.output',
  modules: ['@wxt-dev/module-react'],
  manifest: ({ mode }) => ({
    name: 'Page Remix',
    description:
      'Mods for YouTube, Google, Amazon, Twitch, GitHub and more: hide clutter, see your own stats, build your own with AI. No tracking.',
    // Store builds (npm run zip:store) leave out the pinned key, which the stores
    // don't accept, and the local build stamp.
    ...(process.env.STORE_BUILD ? {} : { key: EXTENSION_KEY, version_name: `${process.env.npm_package_version ?? ''} build ${Date.now()}` }),
    permissions: [
      'storage',
      'unlimitedStorage',
      'scripting',
      'sidePanel',
      'tabs',
      'activeTab',
      'alarms',
      'notifications',
      // Optional companion for Ask AI and Windows private memory readings
      'nativeMessaging',
      // site icons for Ask AI's recent chats, read from the browser's own favicon cache
      'favicon',
      // mods that run code (off until the user allows it in Settings and in the
      // browser's "Allow user scripts" switch); registered, never eval'd
      'userScripts',
      // voice input: records the microphone in an offscreen page while you dictate
      'offscreen',
    ],
    // Optional Task Manager readings. Only Chrome Dev/Canary offer the processes API, and
    // stable Chrome and Edge log a warning for it on every load, so only builds made with
    // PAGE_REMIX_PROCESSES=1 ask for it. Without it, Settings uses its estimates.
    ...(process.env.PAGE_REMIX_PROCESSES ? { optional_permissions: ['processes'] } : {}),
    // No site access at install time. Global mods request HTTP and HTTPS on review.
    // <all_urls> only because Chrome requires it (or activeTab) for screenshots; asked for when you first attach one.
    optional_host_permissions: ['*://*/*', '<all_urls>'],
    // e2e builds pre-grant the test sites, because automation can't click
    // Chrome's permission dialog. Never used for real builds.
    ...(mode === 'e2e'
      ? {
          host_permissions: [
            'https://www.twitch.tv/*',
            'https://player.twitch.tv/*',
            'https://www.reddit.com/*',
            'https://old.reddit.com/*',
            'https://x.com/*',
            'https://kick.com/*',
            'https://www.youtube.com/*',
            'https://www.google.com/*',
            'https://www.amazon.com/*',
            'https://www.linkedin.com/*',
            'https://en.wikipedia.org/*',
            'https://github.com/*',
            'https://news.ycombinator.com/*',
            'https://example.com/*',
          ],
        }
      : {}),
    action: { default_title: 'Open Page Remix', default_icon: { 16: 'icon/16.png', 32: 'icon/32.png', 48: 'icon/48.png', 128: 'icon/128.png' } },
  }),
});
