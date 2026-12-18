import { defineConfig } from 'vite';
import monkey from 'vite-plugin-monkey';
import pkg from './package.json' with { type: 'json' };

const REPO_URL = 'https://github.com/aabaw/teams-status-pilot';
const RELEASE_BASE = `${REPO_URL}/releases/latest/download`;

export default defineConfig({
  plugins: [
    monkey({
      entry: 'src/main.ts',
      userscript: {
        name: 'Teams Status Pilot',
        namespace: REPO_URL,
        version: pkg.version,
        description: pkg.description,
        author: 'aabaw',
        license: 'MIT',
        homepageURL: REPO_URL,
        supportURL: `${REPO_URL}/issues`,
        updateURL: `${RELEASE_BASE}/teams-status-pilot.meta.js`,
        downloadURL: `${RELEASE_BASE}/teams-status-pilot.user.js`,
        match: [
          'https://teams.cloud.microsoft/*',
          'https://teams.microsoft.com/*',
          'https://teams.live.com/*',
          'https://login.microsoftonline.com/*',
        ],
        'run-at': 'document-start',
        noframes: true,
      },
      build: {
        fileName: 'teams-status-pilot.user.js',
        metaFileName: true,
      },
    }),
  ],
});
