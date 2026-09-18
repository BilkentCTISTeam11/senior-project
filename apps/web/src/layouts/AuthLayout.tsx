import { Outlet } from 'react-router';

/** Focused, tab-less shell for login / register / password flows (screens 01, 26, 27–29). */
export function AuthLayout() {
  return (
    <div className="min-h-full bg-white md:bg-ink-50">
      <main className="mx-auto w-full max-w-md px-6 pb-16 pt-6 md:my-10 md:rounded-2xl md:border md:border-ink-200 md:bg-white md:px-8 md:py-8">
        <Outlet />
      </main>
    </div>
  );
}
