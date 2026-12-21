import './app.css'
import { mount } from 'svelte'
import App from './App.svelte'
import Docs from './lib/Docs.svelte'

const target = /** @type {HTMLElement} */ (document.getElementById('app'))
// `/docs/` is the help pages, without the studio behind them
const docs = location.pathname === '/docs' || location.pathname === '/docs/'
const app = docs ? mount(Docs, { target }) : mount(App, { target })

// Keep the ordinary site, help and published apps outside this scope.
if (import.meta.env.PROD && location.pathname === '/hub/' && 'serviceWorker' in navigator) {
    navigator.serviceWorker.register('/hub/worker.js', { scope: '/hub/', updateViaCache: 'none' })
        .catch(error => console.warn('Offline Hub shell unavailable', error))
}

export default app
