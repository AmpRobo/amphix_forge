import { createContext, Fragment, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { en, type MessageKey, type Messages } from './en'
import { ja } from './ja'
import { zh } from './zh'

export type { MessageKey } from './en'

export const LANGUAGES = [
  { id: 'en', label: 'English', htmlLang: 'en' },
  { id: 'zh', label: '中文', htmlLang: 'zh-CN' },
  { id: 'ja', label: '日本語', htmlLang: 'ja' },
] as const

export type Lang = (typeof LANGUAGES)[number]['id']
export type Params = Record<string, string | number | undefined>
export type TFunction = (key: MessageKey, params?: Params) => string

const DEFAULT_LANG: Lang = 'en'
const STORAGE_KEY = 'amphix.lang'
const DICTS: Record<Lang, Messages> = { en, zh, ja }

function isLang(value: unknown): value is Lang {
  return LANGUAGES.some((l) => l.id === value)
}

function loadLang(): Lang {
  const saved = localStorage.getItem(STORAGE_KEY)
  return isLang(saved) ? saved : DEFAULT_LANG
}

function lookup(lang: Lang, key: MessageKey) {
  return DICTS[lang][key] ?? en[key] ?? key
}

function format(template: string, params?: Params) {
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = params?.[name]
    return value === undefined ? match : String(value)
  })
}

interface I18nContextValue {
  lang: Lang
  setLang(lang: Lang): void
  /** Translate `key`, filling `{name}` placeholders from `params`. */
  t: TFunction
  /** Like `t`, but placeholders may be React nodes (links, `<code>`, …). */
  rich(key: MessageKey, nodes: Record<string, ReactNode>): ReactNode
}

const I18nContext = createContext<I18nContextValue | null>(null)

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(loadLang)

  useEffect(() => {
    document.documentElement.lang = LANGUAGES.find((l) => l.id === lang)?.htmlLang ?? lang
  }, [lang])

  const setLang = useCallback((next: Lang) => {
    localStorage.setItem(STORAGE_KEY, next)
    setLangState(next)
  }, [])

  const t = useCallback<TFunction>((key, params) => format(lookup(lang, key), params), [lang])

  const rich = useCallback(
    (key: MessageKey, nodes: Record<string, ReactNode>) =>
      lookup(lang, key)
        .split(/(\{\w+\})/)
        .map((part, i) => {
          const name = /^\{(\w+)\}$/.exec(part)?.[1]
          return <Fragment key={i}>{name && name in nodes ? nodes[name] : part}</Fragment>
        }),
    [lang],
  )

  const value = useMemo(() => ({ lang, setLang, t, rich }), [lang, setLang, t, rich])
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>
}

export function useI18n() {
  const ctx = useContext(I18nContext)
  if (!ctx) throw new Error('useI18n must be used inside <I18nProvider>')
  return ctx
}
