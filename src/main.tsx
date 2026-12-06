// Must come first: installs `window.amphix` when running in a browser.
import './platform'
import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import { I18nProvider } from './i18n'
import { RobotsProvider } from './state/robots'

import './index.css'

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <I18nProvider>
      <RobotsProvider>
        <App />
      </RobotsProvider>
    </I18nProvider>
  </React.StrictMode>,
)

postMessage({ payload: 'removeLoading' }, '*')
