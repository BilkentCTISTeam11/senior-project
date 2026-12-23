import { CAPTURE_PHOTO_SLOTS, type CapturePhotoSlot } from '@keyif/scene-schema';

/**
 * OC-40 (`sc-5h`): the view each photo of the set shows, in the agent's words, behind the photo's size in its list. Before it the
 * agent was told only which photos are close-ups. `CLOSEUP` keeps the word the swatch rule uses.
 */
export const PHOTO_VIEW_WORDS: Readonly<Record<CapturePhotoSlot, string>> = {
  FRONT: 'front',
  DIAGONAL_LEFT: 'front left diagonal',
  DIAGONAL_RIGHT: 'front right diagonal',
  SIDE_LEFT: 'left side',
  SIDE_RIGHT: 'right side',
  SIDE: 'a side',
  BACK: 'back',
  BACK_DIAGONAL_LEFT: 'back left diagonal',
  BACK_DIAGONAL_RIGHT: 'back right diagonal',
  TOP: 'top, from above',
  BOTTOM: 'feet or underside',
  CLOSEUP: 'close-up',
};

/** ", left side" for a stored slot; nothing for a photo without a (known) view. */
export const photoViewSuffix = (slot: string | null | undefined): string => {
  const known = CAPTURE_PHOTO_SLOTS.find((each) => each === slot);
  return known ? `, ${PHOTO_VIEW_WORDS[known]}` : '';
};

/** What the words are worth: they come from the vendor or the phone, and the photo is the evidence. */
export const PHOTO_VIEW_LINE = `The words after a photo's factor name the view it was labelled with. Left and right are the product's as someone facing its
front sees them. A label can be wrong: where a photo plainly shows another side, go by the photo.`;
