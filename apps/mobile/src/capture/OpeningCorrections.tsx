import type { CapturedOpeningIssue } from '../rooms/configurator';
import { OpeningEditor, OpeningList } from './OpeningList';
import { applyOpeningParts, removeOpening } from './store';
import type { CaptureMeta, CaptureRoomInput } from './types';

interface Props {
  input: CaptureRoomInput;
  meta: CaptureMeta | null;
  edited: boolean[];
  disabled: boolean;
  selected: number | null;
  onSelect: (index: number | null) => void;
  issues: CapturedOpeningIssue[];
}

/** The single-room review's openings card: the shared list and editor bound to the capture store (P3-2f §5.1). */
export function OpeningCorrections({ input, meta, edited, disabled, selected, onSelect, issues }: Props) {
  const confidences = input.openings.map((_, index) => meta?.openings[index]?.confidence);
  return <>
    <OpeningList openings={input.openings} confidences={confidences} edited={edited} disabled={disabled} issues={issues} onSelect={onSelect} />
    {selected !== null && input.openings[selected] && <OpeningEditor key={selected} polygon={input.floorPolygon}
      ceilingHeight={input.ceilingHeight} openings={input.openings} index={selected} disabled={disabled}
      onApply={applyOpeningParts} onRemove={removeOpening} onClose={() => onSelect(null)} />}
  </>;
}
