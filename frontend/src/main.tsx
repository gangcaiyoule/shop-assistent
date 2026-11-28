import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import { DesktopApp } from './desktop/desktop-app'
import './index.css'

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {import.meta.env.MODE === 'desktop'
      ? window.shopDesktop ? <DesktopApp api={window.shopDesktop} /> : <main role="alert">无法连接桌面服务，请重新打开店知。</main>
      : <App />}
  </React.StrictMode>,
)
