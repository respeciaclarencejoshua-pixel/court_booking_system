import React from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.jsx'
import './styles.css'
import './booking.css'
import './landing.css'

class AppErrorBoundary extends React.Component {
  state = { error: null }
  static getDerivedStateFromError(error) { return { error } }
  componentDidCatch(error) { console.error('Application render failed:', error) }
  render() {
    if (this.state.error) return <main style={{ maxWidth: 720, margin: '12vh auto', padding: 24, fontFamily: 'sans-serif', color: '#24312a' }}><h1>The app could not load</h1><p>{this.state.error.message}</p><button onClick={() => window.location.reload()}>Reload</button></main>
    return this.props.children
  }
}

createRoot(document.getElementById('root')).render(<AppErrorBoundary><React.StrictMode><App /></React.StrictMode></AppErrorBoundary>)
