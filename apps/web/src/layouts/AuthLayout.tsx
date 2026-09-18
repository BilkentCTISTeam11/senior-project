import { Outlet, useMatches } from 'react-router';
import { cn } from '../lib/cn';

/**
 * Figma "AuthCard": a 440 px (640 px for the vendor form, via `handle.wide`) surface card centred on
 * the ink-100 page. Used by login / register / password / verify flows (screens 01, 26–34).
 */
export function AuthLayout() {
  const wide = useMatches().some((m) => (m.handle as { wide?: boolean } | undefined)?.wide);
  return (
    <div className="flex min-h-full items-center justify-center bg-ink-100 px-4 py-8 md:py-12">
      <main
        className={cn(
          'w-full rounded-[20px] bg-ink-50 px-5 py-8 md:px-8 md:py-10',
          wide ? 'max-w-[640px]' : 'max-w-[440px]',
        )}
      >
        <Outlet />
      </main>
    </div>
  );
}
