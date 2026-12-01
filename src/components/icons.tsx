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

export const SettingsIcon = () => (
  <Icon>
    <circle cx='12' cy='12' r='3' />
    <path d='M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z' />
  </Icon>
)
