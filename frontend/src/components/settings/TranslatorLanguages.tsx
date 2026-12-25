import { toast } from "@/lib/toast"
import { LANGUAGE_NAMES, megabytes, useTranslatorStore, type TranslatorLanguage } from "@/stores/translatorStore"

const remove = (id: TranslatorLanguage["id"]) =>
  void useTranslatorStore.getState().remove(id).catch(() => toast.error(`${LANGUAGE_NAMES[id]} could not be removed`))

/** The languages whose files are on this computer. */
export function TranslatorLanguages({ languages }: { languages: TranslatorLanguage[] }) {
  return (
    <ul className="set-languages">
      {languages.map(({ id, size }) => (
        <li key={id}>
          <span>{LANGUAGE_NAMES[id]}</span>
          <span className="set-line">{megabytes(size)}</span>
          <button type="button" className="set-reset" onClick={() => remove(id)} aria-label={`Remove ${LANGUAGE_NAMES[id]}`}>Remove</button>
        </li>
      ))}
    </ul>
  )
}
