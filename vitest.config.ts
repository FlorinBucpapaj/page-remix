import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// the same "@/" alias as the extension build, so tests can import src/lib modules
export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  // a folder that doesn't exist: no test may load the decision model installed on this computer
  test: { env: { PAGE_REMIX_DECISION_DIR: fileURLToPath(new URL('./tests/no-decision-model', import.meta.url)) } },
});
