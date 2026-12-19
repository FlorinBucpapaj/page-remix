#!/usr/bin/env node
// Store package: the extension zip without the dev-only manifest key.
//   npm run zip:store  ->  .output-store/page-remix-<version>-chrome.zip
import { execSync } from 'node:child_process';
execSync('npx wxt zip', { stdio: 'inherit', env: { ...process.env, STORE_BUILD: '1' } });
