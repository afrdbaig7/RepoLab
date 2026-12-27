import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import './styles.css';
import { Portal } from './studio/Portal';
import { studio } from './studio/api';
import './studio/studio.css';
import './studio/change-lab.css';
import './studio/work-radar.css';
import './studio/blackout.css';
import './studio/workshop.css';
import './studio/portal.css';
import './studio/editor.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>{studio && studio.page !== 'workspace' ? <Portal /> : <App />}</React.StrictMode>,
);
