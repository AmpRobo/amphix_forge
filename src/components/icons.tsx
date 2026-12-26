import type { SVGProps } from 'react'

function Icon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox='0 0 24 24'
      width={18}
      height={18}
      fill='none'
      stroke='currentColor'
      strokeWidth={1.8}
      strokeLinecap='round'
      strokeLinejoin='round'
      aria-hidden
      {...props}
    />
  )
}

export const DashboardIcon = () => (
  <Icon>
    <rect x='3' y='3' width='7' height='9' rx='1.5' />
    <rect x='14' y='3' width='7' height='5' rx='1.5' />
    <rect x='14' y='12' width='7' height='9' rx='1.5' />
    <rect x='3' y='16' width='7' height='5' rx='1.5' />
  </Icon>
)

export const RobotIcon = () => (
  <Icon>
    <path d='M4 20h10' />
    <path d='M7 20v-4l4-6' />
    <circle cx='11' cy='10' r='1.6' />
    <path d='M11 10l6-3' />
    <path d='M17 7l2 2.5M17 7l2.5-1.5' />
  </Icon>
)

export const ReloadIcon = () => (
  <Icon width={15} height={15}>
    <path d='M20 11a8 8 0 1 0-2.3 5.7' />
    <path d='M20 4v7h-7' />
  </Icon>
)

/** A page corner turning clockwise. */
export const RotateIcon = () => (
  <Icon width={15} height={15}>
    <rect x='4' y='11' width='10' height='9' rx='1.5' />
    <path d='M9 6h6a4 4 0 0 1 4 4v3' />
    <path d='M16 11l3 3 3-3' />
  </Icon>
)

/** An arrow into a tray. */
export const SaveIcon = () => (
  <Icon width={15} height={15}>
    <path d='M12 4v11M7 10l5 5 5-5M4 20h16' />
  </Icon>
)

export const FullscreenIcon = () => (
  <Icon width={15} height={15}>
    <path d='M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5' />
  </Icon>
)

export const LogsIcon = () => (
  <Icon>
    <path d='M4 6h16M4 12h10M4 18h13' />
  </Icon>
)

export const ProvisionIcon = () => (
  <Icon>
    <rect x='3' y='4' width='18' height='16' rx='2' />
    <path d='M7 9l3 3-3 3M12 15h5' />
  </Icon>
)

export const FolderIcon = (props: SVGProps<SVGSVGElement>) => (
  <Icon width={15} height={15} {...props}>
    <path d='M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z' />
  </Icon>
)

export const UpIcon = (props: SVGProps<SVGSVGElement>) => (
  <Icon width={15} height={15} {...props}>
    <path d='M12 19V5M5 12l7-7 7 7' />
  </Icon>
)

export const ScriptIcon = (props: SVGProps<SVGSVGElement>) => (
  <Icon width={15} height={15} {...props}>
    <path d='M4 17l6-5-6-5M12 19h8' />
  </Icon>
)

export const SettingsIcon = () => (
  <Icon>
    <circle cx='12' cy='12' r='3' />
    <path d='M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z' />
  </Icon>
)

export const LogoIcon = (props: SVGProps<SVGSVGElement>) => (
  <svg viewBox='0 0 344.43 275.17' fill='currentColor' aria-hidden {...props}>
    <path d='M40.78,179.5c25.55-5.62,33.32-6.89,47.31-6.89,25.78,0,59.4,17.31,67.56,22.96,7.42,5.14,26.21,23.48,63.83,23.48,32.07,0,74.36-32.86,88.55-54.31,1.22-1.84-.85-4.06-2.79-3.02-4.62,2.47-10.36,6.14-17.08,9.85L226.15,3c-.7-1.92-2.65-3.13-4.69-2.99l-79.2,5.42c-.69.05-1.29.5-1.53,1.15l-49.97,137.62c-24.29,6.9-43.54,22.85-52.03,31.66-1.5,1.56-.06,4.1,2.05,3.63ZM185.02,57.04l47.09,128.11c-42.08-3.37-47.2-28.92-82.23-39.6l32.15-88.49c.51-1.39,2.48-1.4,2.99,0Z' />
    <path d='M223.41,246.63c-11.66,3.45-17.9,6.68-36.85,6.54-13.61-.1-39.98-8.49-59.25-19.81-16.65-9.78-29.03-17.76-50.93-17.76-32.84,0-63.36,24.42-75.85,40.2-1.65,2.09.84,4.89,3.11,3.49,12.09-7.47,29.49-18.31,51.97-18.31,19,0,30.68,7.7,45.86,16.3,12.3,6.97,42.85,17.88,69.15,17.88,21.45,0,36.31-4.12,55.23-24.67,1.62-1.76-.15-4.54-2.44-3.86Z' />
    <path d='M343.15,270.83c-11.86-4.84-21.62-13.74-27.59-24.96l-13.4-36.64c-10.01,8.37-16.02,12.57-28.95,20.27-5.31,3.16-15.2,7.92-21.01,10.16l12.91,35.09h61.02l-.08-.22c.27.13.56.22.87.22h15.49c2.25,0,2.83-3.08.75-3.92Z' />
  </svg>
)

/** Sidebar toggle: a panel with its left column, chevron pointing where the column goes. */
export const SidebarToggleIcon = ({ collapsed }: { collapsed: boolean }) => (
  <Icon>
    <rect x='3' y='4' width='18' height='16' rx='2' />
    <path d='M9 4v16' />
    <path d={collapsed ? 'M13 10l2 2-2 2' : 'M16 10l-2 2 2 2'} />
  </Icon>
)

/** Stacked sheets: map / scene layers. */
export const LayersIcon = (props: SVGProps<SVGSVGElement>) => (
  <Icon width={15} height={15} {...props}>
    <path d='M12 3 3 8l9 5 9-5z' />
    <path d='M3 13l9 5 9-5' />
  </Icon>
)

/** Points down; turn it with a class to point elsewhere. */
export const ChevronIcon = (props: SVGProps<SVGSVGElement>) => (
  <Icon width={14} height={14} {...props}>
    <path d='M6 9l6 6 6-6' />
  </Icon>
)
