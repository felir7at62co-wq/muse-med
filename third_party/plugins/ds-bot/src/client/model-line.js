import { modelOf } from './model-menu.js'
import { t } from './i18n.js'

// Muse keeps no Bot models page (Settings → Bots is the one place a Bot is set up), but the
// model lines it showed are still needed by Settings' search and Overview.
export const modelLine = (bot, roster) => {
  const shown = modelOf(bot, roster)
  if (shown === undefined) return t('No model picked yet')
  return shown.served ? shown.name : t('{model} (not available)', { model: shown.name })
}

// A model's name, with its provider when another usable model shares the name.
export const modelName = (entry, catalog) => {
  const name = entry.name ?? entry.ref
  const twin = catalog.some(other => other.ref !== entry.ref && (other.name ?? other.ref) === name)
  return twin ? `${name} · ${entry.providerName ?? entry.ref.split('/')[0]}` : name
}
