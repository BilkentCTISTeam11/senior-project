import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router';
import { restoreSession } from './api/client';
import { dropCacheWithPerson } from './auth/personCache';
import { StepUpDialog } from './auth/StepUpDialog';
import { bootstrapEmbed } from './embed/bootstrap';
import './i18n';
import { dropServerHeadOnNavigate } from './lib/seoHead';
import { router } from './router';
import './styles.css';

bootstrapEmbed();
void restoreSession();
dropServerHeadOnNavigate((listener) => router.subscribe(listener));

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 30_000, retry: 1, refetchOnWindowFocus: false },
  },
});

dropCacheWithPerson(queryClient);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
      {/* M4: the fresh check before risky actions (browser only; the app asks in its own prompt). */}
      <StepUpDialog />
    </QueryClientProvider>
  </StrictMode>,
);
