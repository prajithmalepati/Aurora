import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'
import aurora from './eslint/aurora.js'

/** What a layer may not reach for, and where the thing belongs instead. */
const layer = (files, ...patterns) => ({
  files,
  ignores: ['**/__tests__/**', '**/*.test.*'],
  rules: { 'no-restricted-imports': ['error', { patterns }] },
})
const noInterface = {
  regex: '^(@/|(\\.\\./)+)(components/|App$)',
  message: 'This lies below the interface and may not know it. Move the shared piece down: state to stores/, the rest to lib/.',
}

export default defineConfig([
  globalIgnores(['dist', 'src-tauri/target', 'public']),
  { linterOptions: { reportUnusedDisableDirectives: 'error' } },
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    plugins: { aurora },
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
    rules: { 'aurora/reason': 'error' },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['**/__tests__/**', '**/*.test.*', 'src/test/**'],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      'aurora/one-door': 'error',
      'aurora/one-storage': 'error',
      'aurora/no-new-effect': 'error',
      // a promise nobody waits for fails without a word
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': ['error', { checksVoidReturn: false }],
      // a new kind of song, page or menu has to be answered everywhere
      '@typescript-eslint/switch-exhaustiveness-check': ['error', { considerDefaultExhaustiveForUnions: true }],
      // what comes from outside is `unknown` until it is looked at
      '@typescript-eslint/no-unsafe-argument': 'error',
      '@typescript-eslint/no-unsafe-assignment': 'error',
      '@typescript-eslint/no-unsafe-member-access': 'error',
      '@typescript-eslint/no-unsafe-return': 'error',
      '@typescript-eslint/no-unnecessary-type-assertion': 'error',
      '@typescript-eslint/no-deprecated': 'error',
      '@typescript-eslint/only-throw-error': 'error',
    },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/lib/howlerCompat.ts', 'src/lib/engines/howlerEngine.ts', '**/__tests__/**'],
    rules: {
      '@typescript-eslint/no-restricted-imports': ['error', { paths: [{ name: 'howler', message: 'The player knows only `PlaybackEngine` (types/playback.ts): one song may come from the browser, the next from Aurora\'s own engine. Howler stays inside howlerEngine.ts.' }] }],
    },
  },
  { files: ['src/lib/api.ts'], rules: { 'aurora/one-door': 'off' } },
  { files: ['src/lib/storage.ts'], rules: { 'aurora/one-storage': 'off' } },
  layer(['src/{lib,stores,mix,hooks}/**/*.{ts,tsx}'], noInterface),
  layer(['src/night/**/*.{ts,tsx}'], noInterface, {
    regex: '^(@/|(\\.\\./)+)mix/',
    message: 'The night draws what it is given and does not know the Mix. Hand it over from there.',
  }),
  layer(['src/types/**/*.ts'], { regex: '^(@/|(\\.\\./)+)(?!types)', message: 'types/ holds what the server says and needs nothing else.' }),
  layer(['src/components/ui/**/*.{ts,tsx}'], {
    regex: '^(@/|(\\.\\./)+)(stores|mix|night|hooks)/',
    message: 'A basic part gets what it shows as props and knows no store.',
  }),
])
