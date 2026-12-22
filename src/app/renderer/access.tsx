import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { AccessApp } from './access/AccessApp.js';
import './access.css';
import './challenge/challenge.css';

const root = document.getElementById('root');
if (!root) throw new Error('#root not found');
createRoot(root).render(
  <StrictMode>
    {window.magnusAccess ? <AccessApp bridge={window.magnusAccess} /> : <p className="ac-problem">Мост окна доступа не найден.</p>}
  </StrictMode>,
);
