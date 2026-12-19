import { createRoot } from 'react-dom/client';
import { App } from './App';
import { installPanelTimers } from './panelTiming';
import './style.css';

installPanelTimers();
createRoot(document.getElementById('root')!).render(<App />);
