import js from '@eslint/js'
import globals from 'globals'

export default [
  js.configs.recommended,
  {files: ['explorer/*.mjs'], languageOptions: {globals: globals.node}},
  {files: ['watch/*.js', 'site/*.js'], languageOptions: {globals: globals.browser}}
]
