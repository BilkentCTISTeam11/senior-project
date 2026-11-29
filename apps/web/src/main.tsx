import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router';
import { bootstrapEmbed } from './embed/bootstrap';
import './i18n';
import { dropServerHeadOnNavigate } from './lib/seoHead';
import { router } from './router';
import './styles.css';

bootstrapEmbed();
dropServerHeadOnNavigate((listener) => router.subscribe(listener));

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 30_000, retry: 1, refetchOnWindowFocus: false },
  },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
