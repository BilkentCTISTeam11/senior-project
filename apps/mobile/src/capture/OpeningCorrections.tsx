import type { RoomDocument } from '@keyif/scene-schema';
import { useState } from 'react';
import type { CapturedOpeningIssue } from '../rooms/configurator';
import { addStateOnWall, OpeningEditor, OpeningList, OpeningWallPicker, type AddState } from './OpeningList';
import type { PlanRows } from './PlanRow';
import { addOpening, applyOpeningParts, mergeOpenings, removeOpening } from './store';
import type { CaptureMeta, CaptureRoomInput } from './types';

interface Props {
  input: CaptureRoomInput;
  meta: CaptureMeta | null;
  edited: boolean[];
  disabled: boolean;
  selected: number | null;
  onSelect: (index: number | null) => void;
  issues: CapturedOpeningIssue[];
  /** The add flow (P3-2f §5.3); the review screen owns it, because a plan tap also picks the wall. */
  adding: AddState | null;
  onAdding: (state: AddState | null) => void;
  /** P3-2f6a: 'none' when the screen renders the wall picker itself (under its plan). */
  renderPicker?: 'inline' | 'none';
  /** The objects the review plan shows, for the editor preview and its object warning (P3-2f6b, 2f6g). */
  objects?: RoomDocument['capturedObjects'];
  /** The review plan's numbers and highlight. */
  planRows?: PlanRows;
}

/** The single-room review's openings card: the shared list and editor bound to the capture store (P3-2f §5.1, §5.3). */
export function OpeningCorrections({ input, meta, edited, disabled, selected, onSelect, issues, adding, onAdding, renderPicker = 'inline', objects, planRows }: Props) {
  const [status, setStatus] = useState('');
  const confidences = input.openings.map((_, index) => meta?.openings[index]?.confidence);
  return <>
    <OpeningList planRows={planRows} openings={input.openings} confidences={confidences} edited={edited} disabled={disabled} issues={issues}
      status={status} adding={!!adding}
      onSelect={(index) => { setStatus(''); onSelect(index); }}
      onAddStart={(mode) => { setStatus(''); onSelect(null); onAdding({ mode }); }} />
    {renderPicker === 'inline' && adding && !adding.opening && <OpeningWallPicker polygon={input.floorPolygon} mode={adding.mode} noRoomWall={adding.noRoomWall} disabled={disabled}
      onPick={(wallIndex) => onAdding(addStateOnWall(input, input.openings, adding.mode, wallIndex, undefined, undefined, 'list'))} onCancel={() => onAdding(null)} />}
    {selected !== null && input.openings[selected] && <OpeningEditor key={selected} polygon={input.floorPolygon}
      ceilingHeight={input.ceilingHeight} openings={input.openings} index={selected} disabled={disabled} entranceNotes objects={objects}
      onApply={applyOpeningParts} onRemove={removeOpening} onMerge={mergeOpenings} onAnnounce={setStatus} onClose={() => onSelect(null)} />}
    {adding?.opening && <OpeningEditor key="add" polygon={input.floorPolygon} ceilingHeight={input.ceilingHeight} openings={input.openings}
      index={input.openings.length} adding={adding.opening} autoMark={adding.source === 'list'} disabled={disabled} entranceNotes objects={objects}
      onApply={applyOpeningParts} onRemove={removeOpening} onAdd={addOpening} onAnnounce={setStatus} onClose={() => onAdding(null)} />}
  </>;
}
