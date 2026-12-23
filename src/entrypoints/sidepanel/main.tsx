import { createRoot } from 'react-dom/client';
import { App } from './App';
import { installPanelTimers } from './panelTiming';
import '@/kit/theme.css';
import '@/kit/kit.css';
import './style.css';

installPanelTimers();
createRoot(document.getElementById('root')!).render(<App />);
