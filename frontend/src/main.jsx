import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.jsx';
import { AuthProvider } from './AuthContext.jsx';
import { LibraryProvider } from './LibraryContext.jsx';
import { ErrorBoundary } from './ErrorBoundary.jsx';
import './styles.css';
import './site.css';
import './trust.css';

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <ErrorBoundary text="Something went wrong. Reload PokerLab to continue.">
      <AuthProvider>
        <LibraryProvider>
          <App />
        </LibraryProvider>
      </AuthProvider>
    </ErrorBoundary>
  </React.StrictMode>
);
