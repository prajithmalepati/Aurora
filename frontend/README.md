# React + TypeScript + Vite

This template provides a minimal setup to get React working in Vite with HMR and some ESLint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Oxc](https://oxc.rs)
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/)

## React Compiler

The React Compiler is not enabled on this template because of its impact on dev & build performances. To add it, see [this documentation](https://react.dev/learn/react-compiler/installation).

## Expanding the ESLint configuration

If you are developing a production application, we recommend updating the configuration to enable type-aware lint rules:

```js
export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      // Other configs...

      // Remove tseslint.configs.recommended and replace with this
      tseslint.configs.recommendedTypeChecked,
      // Alternatively, use this for stricter rules
      tseslint.configs.strictTypeChecked,
      // Optionally, add this for stylistic rules
      tseslint.configs.stylisticTypeChecked,

      // Other configs...
    ],
    languageOptions: {
      parserOptions: {
        project: ['./tsconfig.node.json', './tsconfig.app.json'],
        tsconfigRootDir: import.meta.dirname,
      },
      // other options...
    },
  },
])
```

You can also install [eslint-plugin-react-x](https://github.com/Rel1cx/eslint-react/tree/main/packages/plugins/eslint-plugin-react-x) and [eslint-plugin-react-dom](https://github.com/Rel1cx/eslint-react/tree/main/packages/plugins/eslint-plugin-react-dom) for React-specific lint rules:

```js
// eslint.config.js
import reactX from 'eslint-plugin-react-x'
import reactDom from 'eslint-plugin-react-dom'

export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      // Other configs...
      // Enable lint rules for React
      reactX.configs['recommended-typescript'],
      // Enable lint rules for React DOM
      reactDom.configs.recommended,
    ],
    languageOptions: {
      parserOptions: {
        project: ['./tsconfig.node.json', './tsconfig.app.json'],
        tsconfigRootDir: import.meta.dirname,
      },
      // other options...
    },
  },
])
```

## Browser playback checks

`npm run test:e2e` drives the real audio orchestrator in headless Chromium (muted) and checks gapless handoff at crossfade 0, 3 and 5 seconds, repeat-one loops (including a trimmed playlist entry), and that skipping out of a loop leaves exactly one sound playing. It starts nothing itself. Run a sidecar on scratch data and the dev server first, then point the check at them:

```sh
export AURORA_DATA_DIR=/tmp/aurora-e2e AURORA_DB_PATH=/tmp/aurora-e2e/aurora.db
AURORA_PORT=8011 AURORA_TOKEN=devtoken cargo run -p aurora_server   # in rust/
npx vite --port 5181 --strictPort                                    # in frontend/
AURORA_E2E_API=http://127.0.0.1:8011 AURORA_E2E_APP=http://localhost:5181 \
AURORA_E2E_TOKEN=devtoken AURORA_E2E_AUDIO=/path/to/test/audio npm run test:e2e
```

The audio folder needs these files (short generated tones are enough): `tone_16_44.flac`, `tone.mp3`, `tone.wav` (5 s each) and `len_20s.flac` (20 s). Pass scenario names (`gapless-0`, `repeat-one-3`, …) to run a subset.
