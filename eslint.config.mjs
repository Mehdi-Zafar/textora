import { globalIgnores } from 'eslint/config'
import sharedConfig from '@textora/config/eslint'

export default [
  globalIgnores([
    '**/dist/',
    '**/coverage/',
    'apps/api/src/generated/',
    '**/.pytest_cache/',
    '**/.ruff_cache/',
    '**/__pycache__/',
    '**/.venv/',
    'data/',
    'playwright-report/',
    'test-results/',
  ]),
  ...sharedConfig,
]
