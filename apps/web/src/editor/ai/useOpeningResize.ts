import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { openingHoleOf, productFitsOpening, validateOpeningResize, wallsOf } from '@keyif/scene-engine';
import { type RoomDocument } from '@keyif/scene-schema';
import { isApiError } from '../../api/client';
import { type RoomView, useUpdateRoom } from '../../rooms/rooms.api';
import { fetchProductsBatch } from '../editor.api';
import { fitOpeningScene, type OpeningRailPatch, useEditorStore, validateEditorScene } from '../editor.store';
import { issueText } from '../issues';
import { toOpeningInput, toStructureOpeningInput } from '../openingInput';
import { refreshRoom, takeRoom } from '../refreshRoom';
import { type AiOpeningResize, type AiOpeningSpan } from './ai.types';
import { newBlockIssues } from './mergeProposal';

/** Within this distance (metres) an opening counts as having a suggestion's `from` or `to` size and offset. */
export const RESIZE_MATCH_M = 0.001;

/**
 * Where the room stands for a suggestion: the opening still has its `from` size (the room change is still to do), it already has
 * the `to` size (an earlier approval's PATCH went through before a later failure: only the product is left; review M5a), or
 * anything else (the opening was edited or removed: the suggestion no longer applies).
 */
export type OpeningResizeState = 'FROM' | 'TO' | 'STALE';

export function openingResizeState(room: Pick<RoomDocument, 'openings'>, resize: AiOpeningResize): OpeningResizeState {
  const opening = room.openings.find((o) => o.id === resize.openingId && o.type === resize.openingKind);
  if (!opening) return 'STALE';
  const at = (span: AiOpeningSpan) =>
    Math.abs(opening.width - span.width) <= RESIZE_MATCH_M + 1e-9 &&
    Math.abs(opening.height - span.height) <= RESIZE_MATCH_M + 1e-9 &&
    Math.abs(opening.offset - span.offset) <= RESIZE_MATCH_M + 1e-9;
  return at(resize.from) ? 'FROM' : at(resize.to) ? 'TO' : 'STALE';
}

export type OpeningResizeResult = { ok: true; resized: boolean } | { ok: false; message: string };

const SIZE_ERROR_KEY = {
  RANGE: 'editor.openingSizeInvalid',
  TOO_WIDE: 'editor.openingSizeTooWide',
  TOO_TALL: 'editor.openingSizeTooTall',
  OVERLAP: 'editor.openingSizeOverlap',
} as const;

/**
 * AI-07 E6f: the user's approval of a nearest-size door/window suggestion, after the proposal was applied. The AI never changes the
 * room: this is the editor's own room PATCH (owner-scoped, `baseUpdatedAt` optimistic check), the same path as "Ürünle değiştir".
 *
 * 1. The opening must still have the suggestion's `from` size, or already its `to` size (idempotent retry: no second PATCH).
 * 2. With `from`: the resize must pass the editor's opening rules, and the current design with the resized room, the product and
 *    the widened rails must raise no new BLOCK (only this design is checked).
 * 3. The product is fetched and must still be available, of the opening's type and of the `to` frame size (security L2).
 * 4. `PATCH /rooms/:id` with the opening list and `baseUpdatedAt` of the same cached room version (security L1; refused without
 *    one), then `takeRoom` (not undoable, as in task 50-A); a 409 refreshes ("try again" or "no longer valid" by the refreshed room),
 *    a 404 refuses and drops the cached room. 5. `fitOpeningProduct` sets the product and widens the rails in ONE undo step; a
 *    locked editor is reported, never shown as done (review F2). Refused while an opening draft is unconfirmed (review F1); the
 *    BLOCK check of step 2 runs on the `to` path too.
 */
export function useOpeningResize() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const update = useUpdateRoom();
  const [busy, setBusy] = useState(false);
  // A second tap while the first approval runs is ignored (state updates are not synchronous).
  const running = useRef(false);
  const fail = (message: string): OpeningResizeResult => ({ ok: false, message });
  const stale = () => fail(t('editor.ai.resize.stale'));

  /** The editor's opening lists in PATCH form, key order fixed, for comparing two room documents. */
  const openingLists = (doc: Pick<RoomDocument, 'openings' | 'structureOpenings'>) =>
    JSON.stringify([doc.openings.map(toOpeningInput), (doc.structureOpenings ?? []).map(toStructureOpeningInput)]);

  /** After a refresh: still the same suggestion (try again) or not any more. */
  const afterRefresh = (resize: AiOpeningResize) => {
    const room = useEditorStore.getState().room;
    return room && openingResizeState(room, resize) !== 'STALE' ? fail(t('editor.ai.resize.retry')) : stale();
  };

  const run = async (resize: AiOpeningResize): Promise<OpeningResizeResult> => {
    const start = useEditorStore.getState();
    if (!start.room || !start.scene || !start.roomId || start.readOnly || start.aiPhase !== 'idle') return fail(t('editor.ai.blocked'));
    // Review F1: an opening the user is still adding lives in the editor's room; a PATCH would save it unconfirmed.
    if (start.draftOpeningId !== null) return fail(t('editor.ai.resize.draftOpen'));
    if (openingResizeState(start.room, resize) === 'STALE') return stale();

    let product;
    try {
      product = (await fetchProductsBatch([resize.productId])).find((p) => p.id === resize.productId);
    } catch {
      return fail(t('common.error'));
    }
    // Security L2: the product must still be what was suggested: available, of the opening's type and of the `to` frame size.
    if (!product || !product.available || product.opening?.openingType !== resize.openingKind || !productFitsOpening(openingHoleOf(product.opening, product), resize.to)) {
      return fail(t('editor.ai.resize.unavailable'));
    }
    useEditorStore.getState().addProducts([product]);

    // The fetch took time: everything below reads the editor as it is now.
    const now = useEditorStore.getState();
    const { room, scene, roomId } = now;
    if (!room || !scene || !roomId || now.readOnly || now.aiPhase !== 'idle') return fail(t('editor.ai.blocked'));
    if (now.draftOpeningId !== null) return fail(t('editor.ai.resize.draftOpen'));
    const state = openingResizeState(room, resize);
    if (state === 'STALE') return stale();
    const railPatch: OpeningRailPatch | undefined =
      resize.openingKind === 'WINDOW' ? { oldSpan: { offset: resize.from.offset, width: resize.from.width } } : undefined;

    const opening = room.openings.find((o) => o.id === resize.openingId)!;
    if (state === 'FROM') {
      const wall = wallsOf(room.floorPolygon)[opening.wallIndex];
      const problem = validateOpeningResize({
        offset: resize.to.offset,
        width: resize.to.width,
        height: resize.to.height,
        sillHeight: opening.sillHeight,
        wallLength: wall?.length ?? 0,
        ceilingHeight: room.ceilingHeight,
        siblings: room.openings.filter((o) => o.id !== opening.id && o.wallIndex === opening.wallIndex),
      });
      if (problem) return fail(t(SIZE_ERROR_KEY[problem]));
    }
    const target: RoomDocument = state === 'FROM'
      ? { ...room, openings: room.openings.map((o) => (o.id === opening.id ? { ...o, width: resize.to.width, height: resize.to.height, offset: resize.to.offset } : o)) }
      : room;
    // Both paths: the current design with the product and the widened rails must raise no new BLOCK (review item 8).
    const next = fitOpeningScene(scene, target, resize.openingId, { productId: resize.productId }, now.products, railPatch);
    const validation = validateEditorScene(target, next, now.products, now.validationBaseline, now.surfaceValidationBaseline, now.customFurnitureBaseline);
    const blocks = newBlockIssues(now.validation, validation);
    if (blocks.length > 0) return fail(issueText(t as never, blocks[0]!));

    if (state === 'FROM') {
      // Security L1/L1b: the opening list and `baseUpdatedAt` come from the same room version, or nothing is sent.
      const view = qc.getQueryData<RoomView>(['room', roomId]);
      if (!view?.updatedAt) return fail(t('editor.ai.resize.retry'));
      if (openingLists(view.document) !== openingLists(room)) {
        try {
          await refreshRoom(qc, roomId);
        } catch {
          return fail(t('common.error'));
        }
        return afterRefresh(resize);
      }
      try {
        const result = await update.mutateAsync({
          id: roomId,
          input: {
            openings: target.openings.map(toOpeningInput),
            structureOpenings: (room.structureOpenings ?? []).map(toStructureOpeningInput),
            baseUpdatedAt: view.updatedAt,
          },
        });
        takeRoom(qc, roomId, result);
      } catch (e) {
        if (isApiError(e) && e.statusCode === 404) {
          // Not this user's room (or gone): drop the cached room so the card disappears instead of offering a dead button.
          qc.removeQueries({ queryKey: ['room', roomId], exact: true });
          return stale();
        }
        if (isApiError(e) && e.statusCode === 409) {
          try {
            await refreshRoom(qc, roomId);
          } catch {
            return stale();
          }
          return afterRefresh(resize);
        }
        return fail(
          !isApiError(e)
            ? t('common.error')
            : e.code === 'STRUCTURE_INVALID' // the door/window would sit behind a column or wall (task 40)
              ? t('editor.structures.blocksOpening')
              : e.code === 'STRUCTURE_OPENING_INVALID'
                ? t('editor.structureOpeningInvalid')
                : e.message,
        );
      }
    }

    // The user opened another design while the room was saved: this one's product must not land there.
    if (useEditorStore.getState().designId !== now.designId) return stale();
    useEditorStore.getState().fitOpeningProduct(resize.openingId, { productId: resize.productId }, railPatch);
    // Review F2: the action is a no-op when the editor got locked meanwhile; then the room is at `to` and a later tap fits it.
    const fitted = useEditorStore.getState().scene?.openings.some((o) => o.openingId === resize.openingId && o.productId === resize.productId);
    if (!fitted) return fail(t('editor.ai.resize.notFitted'));
    return { ok: true, resized: state === 'FROM' };
  };

  const approve = async (resize: AiOpeningResize): Promise<OpeningResizeResult> => {
    if (running.current) return fail(t('editor.ai.blocked'));
    running.current = true;
    setBusy(true);
    try {
      return await run(resize);
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  return { approve, busy };
}
