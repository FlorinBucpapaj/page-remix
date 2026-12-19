import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// the same "@/" alias as the extension build, so tests can import src/lib modules
export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
});
