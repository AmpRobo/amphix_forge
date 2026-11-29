import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import { RobotsProvider } from './state/robots'

import './index.css'

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <RobotsProvider>
      <App />
    </RobotsProvider>
  </React.StrictMode>,
)

postMessage({ payload: 'removeLoading' }, '*')
