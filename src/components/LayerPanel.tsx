import { useCallback, useId, useState } from 'react'
import { useI18n, type MessageKey } from '@/i18n'
import { ChevronIcon, LayersIcon, SidebarToggleIcon } from './icons'
import { cx, Switch } from './ui'

/**
 * The 3D view's settings column: a Layer Menu that opens into switches, grouped by stack
 * (robot, perception, routing, planning), that show or hide each layer of the scene.
 */

export type LayerId = 'robotModel' | 'pointCloud' | 'objects' | 'trajectory'
export type Layers = Record<LayerId, boolean>

/**
 * Routing has no layers until robots publish routes. The planned trajectory has its switch but
 * nothing to draw yet: robots do not send one.
 */
const LAYER_GROUPS: Array<{ id: string; label: MessageKey; layers: Array<{ id: LayerId; label: MessageKey }> }> = [
  { id: 'robot', label: 'layers.robot', layers: [{ id: 'robotModel', label: 'layers.robotModel' }] },
  {
    id: 'perception',
    label: 'layers.perception',
    layers: [
      { id: 'pointCloud', label: 'layers.pointCloud' },
      { id: 'objects', label: 'layers.objects' },
    ],
  },
  { id: 'routing', label: 'layers.routing', layers: [] },
  { id: 'planning', label: 'layers.planning', layers: [{ id: 'trajectory', label: 'layers.trajectory' }] },
]

interface ViewSettings {
  panelOpen: boolean
  layerMenuOpen: boolean
  layers: Layers
}

const STORAGE_KEY = 'amphix.view3d'
const DEFAULTS: ViewSettings = {
  panelOpen: true,
  layerMenuOpen: false,
  layers: { robotModel: true, pointCloud: true, objects: true, trajectory: true },
}

function bool(value: unknown, fallback: boolean) {
  return typeof value === 'boolean' ? value : fallback
}

function load(): ViewSettings {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Partial<ViewSettings> | null
    const layers = (saved?.layers ?? {}) as Partial<Layers>
    return {
      panelOpen: bool(saved?.panelOpen, DEFAULTS.panelOpen),
      layerMenuOpen: bool(saved?.layerMenuOpen, DEFAULTS.layerMenuOpen),
      layers: Object.fromEntries(
        Object.entries(DEFAULTS.layers).map(([id, on]) => [id, bool(layers[id as LayerId], on)]),
      ) as Layers,
    }
  } catch {
    return DEFAULTS
  }
}

/** Panel, menu and layer visibility, kept across reloads and shared by every robot. */
export function useViewSettings() {
  const [settings, setSettings] = useState(load)
  const update = useCallback((change: (s: ViewSettings) => ViewSettings) => {
    setSettings((s) => {
      const next = change(s)
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
      return next
    })
  }, [])
  return {
    ...settings,
    setPanelOpen: useCallback((panelOpen: boolean) => update((s) => ({ ...s, panelOpen })), [update]),
    setLayerMenuOpen: useCallback((layerMenuOpen: boolean) => update((s) => ({ ...s, layerMenuOpen })), [update]),
    setLayer: useCallback(
      (id: LayerId, on: boolean) => update((s) => ({ ...s, layers: { ...s.layers, [id]: on } })),
      [update],
    ),
  }
}

/** Opens the settings column again; sits in the view's top-left corner while the column is hidden. */
export function ShowSettingsButton({ onClick }: { onClick(): void }) {
  const { t } = useI18n()
  const label = t('view3d.showSettings')
  return (
    <button
      type='button'
      aria-label={label}
      title={label}
      onClick={onClick}
      className='pointer-events-auto rounded-md bg-ink-950/80 p-1 text-ink-400 transition hover:bg-ink-800 hover:text-ink-50'
    >
      <SidebarToggleIcon collapsed />
    </button>
  )
}

export function LayerPanel({
  layers,
  onLayer,
  menuOpen,
  onMenuOpen,
  onHide,
}: {
  layers: Layers
  onLayer(id: LayerId, on: boolean): void
  menuOpen: boolean
  onMenuOpen(open: boolean): void
  onHide(): void
}) {
  const { t } = useI18n()
  const menuId = useId()
  const hideLabel = t('view3d.hideSettings')
  return (
    <aside aria-label={t('view3d.settings')} className='flex w-52 shrink-0 flex-col border-r border-ink-800 bg-ink-900'>
      <header className='flex items-center justify-between border-b border-ink-800 py-1.5 pr-1.5 pl-3'>
        <h3 className='text-[11px] font-semibold tracking-[0.14em] text-ink-400 uppercase'>{t('view3d.settings')}</h3>
        <button
          type='button'
          aria-label={hideLabel}
          title={hideLabel}
          onClick={onHide}
          className='rounded-md p-1 text-ink-400 transition hover:bg-ink-800 hover:text-ink-50'
        >
          <SidebarToggleIcon collapsed={false} />
        </button>
      </header>

      <div className='min-h-0 flex-1 overflow-y-auto p-1.5'>
        <button
          type='button'
          aria-expanded={menuOpen}
          aria-controls={menuId}
          onClick={() => onMenuOpen(!menuOpen)}
          className='flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-xs font-semibold text-ink-50 transition hover:bg-ink-800'
        >
          <LayersIcon className='shrink-0 text-ink-400' />
          <span className='flex-1 text-left'>{t('view3d.layerMenu')}</span>
          <ChevronIcon className={cx('shrink-0 text-ink-400 transition-transform', !menuOpen && '-rotate-90')} />
        </button>

        {menuOpen && (
          <div id={menuId} className='mt-1 ml-3 flex flex-col gap-1.5 border-l border-ink-800 pl-1.5'>
            {LAYER_GROUPS.map((group) => (
              <div key={group.id} role='group' aria-labelledby={`${menuId}-${group.id}`}>
                <div
                  id={`${menuId}-${group.id}`}
                  className='px-2 pt-1 pb-0.5 text-[10px] font-semibold tracking-[0.14em] text-ink-400 uppercase'
                >
                  {t(group.label)}
                </div>
                {group.layers.length > 0 ? (
                  group.layers.map((layer) => (
                    <Switch key={layer.id} checked={layers[layer.id]} onChange={(on) => onLayer(layer.id, on)}>
                      {t(layer.label)}
                    </Switch>
                  ))
                ) : (
                  <p className='px-2 py-1 text-[11px] text-ink-600'>{t('layers.none')}</p>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </aside>
  )
}
