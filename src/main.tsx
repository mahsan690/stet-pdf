import '@fontsource-variable/schibsted-grotesk/wght.css'
import './styles.css'
import { createRoot } from 'react-dom/client'
import { Editor, Toast } from './components/Editor.tsx'
import { Home } from './components/Home.tsx'
import { Password } from './components/Password.tsx'
import { engine } from './engine/client.ts'
import { useApp } from './store.ts'

function App() {
  const stage = useApp((s) => s.stage)
  return <>{stage === 'editor' ? <Editor /> : <Home />}<Password /><Toast /></>
}
createRoot(document.getElementById('root')!).render(<App />)
// start fetching the PDF engine while the person picks a file
setTimeout(() => engine.warm(), 300)
