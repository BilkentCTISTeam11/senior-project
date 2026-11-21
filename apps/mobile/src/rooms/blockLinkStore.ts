import { create } from 'zustand';
import type { AddDoorBody, DoorLinkError } from '../capture/homeCapture.api';

/**
 * Review 2 minor 8: the door link of a placed block that could not be created ("Kapıyı bağla"), kept per home OUTSIDE the screen's hook. The save and its
 * link call outlive the screen (the user can leave while they run), so a failure that arrives after the hook unmounted must still be there when the home
 * screen opens again. Memory only: it does not survive an app kill (the link is one tap on the card, and the placement itself is already saved).
 */
export interface PendingBlockLink { homeId: string; body: AddDoorBody; reason: DoorLinkError }
interface BlockLinkState { links: Record<string, PendingBlockLink> }
export const useBlockLinkStore = create<BlockLinkState>(() => ({ links: {} }));

export function rememberBlockLink(link: PendingBlockLink): void {
  useBlockLinkStore.setState((state) => ({ links: { ...state.links, [link.homeId]: link } }));
}
export function forgetBlockLink(homeId: string): void {
  useBlockLinkStore.setState((state) => {
    const { [homeId]: _gone, ...links } = state.links;
    return { links };
  });
}
