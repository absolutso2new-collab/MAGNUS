import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ApprovalApp } from './approval/ApprovalApp.js';
import './approval.css';
import './challenge/challenge.css';

const root = document.getElementById('root');
if (!root) throw new Error('#root not found');
createRoot(root).render(
  <StrictMode>
    {window.magnusApproval ? <ApprovalApp bridge={window.magnusApproval} /> : <p className="ap-problem">Мост окна одобрения не найден.</p>}
  </StrictMode>,
);
