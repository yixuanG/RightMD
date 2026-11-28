// Entry point: styles, then the app.
import './style.css'
import { createApp } from './app.js'

const app = createApp()
app.boot()
window.__rea = app.debug
