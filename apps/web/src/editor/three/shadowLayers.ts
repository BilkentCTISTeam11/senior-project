/**
 * Task 17: three.js Layers index reserved for the room shell's shadow-only occluders — meshes that
 * must keep blocking the exterior sun no matter what the interactive wall/ceiling fade currently
 * shows, and that must stay invisible to the interior lamps' own shadow cameras (each extra caster
 * there costs six cube-map passes). `RoomShell` puts its shadow-only meshes exclusively on this
 * layer; `Lights.tsx`'s exterior directional light enables it on its own shadow camera only.
 */
export const SHADOW_ONLY_LAYER = 1;
