import './app.css'
import { mount } from 'svelte'
import App from './App.svelte'
import Docs from './lib/Docs.svelte'
import { keepOffline } from './lib/offline-shell.svelte.js'

const target = /** @type {HTMLElement} */ (document.getElementById('app'))
// `/docs/` is the help pages, without the studio behind them
const docs = location.pathname === '/docs' || location.pathname === '/docs/'
// someone following a published link may never come back
if (!docs && !new URLSearchParams(location.search).has('gist')) void keepOffline()

export default mount(docs ? Docs : App, { target })
