import { StrictMode, Suspense, lazy } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import './styles.css';
import { I18nProvider } from './i18n';
import { PageLoader, ToastProvider } from './components/ui';

const SignPage = lazy(() => import('./pages/Sign'));
const ShareStart = lazy(() => import('./pages/Public').then((m) => ({ default: m.ShareStart })));
const Verify = lazy(() => import('./pages/Public').then((m) => ({ default: m.Verify })));
const Privacy = lazy(() => import('./pages/Public').then((m) => ({ default: m.Privacy })));
const Admin = lazy(() => import('./pages/Admin'));

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <I18nProvider>
      <ToastProvider>
        <BrowserRouter>
          <Suspense fallback={<PageLoader />}>
            <Routes>
              <Route path="/s/:slug" element={<SignPage />} />
              <Route path="/t/:slug" element={<ShareStart />} />
              <Route path="/verify" element={<Verify />} />
              <Route path="/verify/:id" element={<Verify />} />
              <Route path="/privacy" element={<Privacy />} />
              <Route path="/*" element={<Admin />} />
            </Routes>
          </Suspense>
        </BrowserRouter>
      </ToastProvider>
    </I18nProvider>
  </StrictMode>,
);
