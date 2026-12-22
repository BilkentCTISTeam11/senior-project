/** Renoda AI mascot (studio lamp). Only for places that represent the assistant; the main Renoda logo stays untouched. */
export const MASCOT_AVATAR_SRC = '/images/renoda-ai/avatar.svg';
export const MASCOT_WELCOME_SRC = '/images/renoda-ai/karsilama.webp';

/** Decorative avatar: the surrounding button, heading or message label already carries the accessible name. */
export function MascotAvatar({ size = 32, className = '' }: { size?: number; className?: string }) {
  return <img aria-hidden="true" alt="" src={MASCOT_AVATAR_SRC} width={size} height={size} draggable={false}
    style={{ width: size, height: size }} className={`pointer-events-none shrink-0 select-none object-contain ${className}`} />;
}

/** Full illustration with the sofa: welcome screens only. */
export function MascotWelcome({ className = '' }: { className?: string }) {
  return <img aria-hidden="true" alt="" src={MASCOT_WELCOME_SRC} width={1200} height={800} draggable={false} loading="lazy"
    className={`pointer-events-none aspect-[3/2] select-none object-contain ${className}`} />;
}
