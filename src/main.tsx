import { createRoot } from 'react-dom/client'
import App from './App'
import { installConsoleCapture } from './services/infrastructure/consoleCapture'

installConsoleCapture()

createRoot(document.getElementById('root')!).render(
  <App />,
)
