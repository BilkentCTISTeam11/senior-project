import { create } from 'zustand';

/**
 * LV-8g-2: facts the shell reports to the lights. `cutFailed`: a room with a skylight whose ceiling cut came back null (a dropped area or the frame
 * meets a ring, the cut failed, non-finite numbers): the slab stays closed for the sun, so the sky fill must not light the room either.
 */
export const useSkylightStatus = create<{ cutFailed: boolean }>(() => ({ cutFailed: false }));
