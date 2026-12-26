import {
  effectiveRoom, electricalFaces, electricalKind, electricalPointFindings, electricalPointWarnings, facedWall, type DoorLeaves, type ElectricalFace,
  type ElectricalPointFinding, type ElectricalPointWarning,
} from '@keyif/scene-engine';
import type { ElectricalPoint, ElectricalWallRef, RoomDocument, SceneDocument } from '@keyif/scene-schema';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { EditorProduct } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { resolveOpeningProduct } from '../openings';
import { useRoomLength } from '../roomLength';
import { electricalUi, useElectricalEdit, type ElectricalRefusal, type ElectricalSource } from './electrical.store';

export interface NumberedFace extends ElectricalFace { number: number; key: string }
export interface ElectricalView {
  faces: readonly NumberedFace[];
  /** Points that are drawn. */
  placed: readonly ElectricalPoint[];
  /** Points whose wall is gone or has become too short. */
  lost: readonly ElectricalPoint[];
  /** How many points are of a kind that this version does not know. */
  unknown: number;
  /** What the panel says of a placed point. */
  notes: ReadonlyMap<string, readonly (ElectricalPointFinding | ElectricalPointWarning)[]>;
}

export const wallKey = (on: ElectricalWallRef): string => ('wallId' in on ? `w:${on.wallId}` : `${on.side}:${on.structureId}`);

/** What the products in the doors say about their leaves; a door without a product goes by its own kind. */
function doorLeaves(room: RoomDocument, scene: SceneDocument, products: Record<string, EditorProduct>): Map<string, DoorLeaves> {
  const leaves = new Map<string, DoorLeaves>();
  for (const door of [...room.openings, ...(room.structureOpenings ?? [])]) {
    const operation = door.type === 'DOOR' && resolveOpeningProduct(scene, door, products)?.product.opening?.operation;
    if (operation) leaves.set(door.id, operation === 'SLIDING' || operation === 'FIXED' ? 'NONE' : operation === 'DOUBLE_LEAF' ? 'TWO' : 'ONE');
  }
  return leaves;
}

export function electricalView(roomIn: RoomDocument, scene: SceneDocument, products: Record<string, EditorProduct>): ElectricalView {
  const room = effectiveRoom(roomIn, scene), points = scene.electrical?.points ?? [];
  const structures: string[] = [];
  const faces = electricalFaces(room, scene).map((face, i): NumberedFace => {
    const { on } = face;
    if ('wallId' in on) return { ...face, number: i + 1, key: wallKey(on) };
    if (!structures.includes(on.structureId)) structures.push(on.structureId);
    return { ...face, number: structures.indexOf(on.structureId) + 1, key: wallKey(on) };
  });
  const findings = electricalPointFindings(room, scene, points);
  const warnings = electricalPointWarnings(room, scene, points, doorLeaves(room, scene, products));
  const isLost = (p: ElectricalPoint) => findings.get(p.id)?.some((f) => f === 'NO_WALL' || f === 'PAST_END') ?? false;
  const known = points.filter((p) => electricalKind(p.kind));
  const placed = known.filter((p) => !isLost(p));
  return {
    faces,
    placed,
    lost: known.filter(isLost),
    unknown: points.length - known.length,
    notes: new Map(placed.map((p) => [p.id, [...(findings.get(p.id) ?? []), ...(warnings.get(p.id) ?? [])]])),
  };
}

export function useElectricalView(): ElectricalView | null {
  const room = useEditorStore((s) => s.room);
  const scene = useEditorStore((s) => s.scene);
  const products = useEditorStore((s) => s.products);
  return useMemo(() => (room && scene ? electricalView(room, scene, products) : null), [room, scene, products]);
}

/** The wall of a point as somebody in front of it sees it: `alongOf` turns the stored distance into the one from the left end, and back. */
export function facedWallOf(on: ElectricalWallRef): { length: number; alongOf: (along: number) => number } | null {
  const { room, scene } = useEditorStore.getState();
  const faced = room && scene && facedWall(effectiveRoom(room, scene), on);
  return faced ? { length: faced.segment.length, alongOf: faced.alongOf } : null;
}

/** The words of the panel, in the language and the unit of the account. */
export function useElectricalTexts() {
  const { t } = useTranslation();
  const { unit, text: length } = useRoomLength();
  const kind = (key: string) => t(`editor.electrical.kind.${key}`);
  const wall = ({ on, number }: NumberedFace) => ('side' in on ? t('editor.kitchen.pick.face', { n: number, side: on.side }) : t('editor.wallN', { n: number }));
  /** "Priz, Duvar 2, soldan 1200 mm, yükseklik 400 mm" */
  const point = (p: ElectricalPoint, view: ElectricalView): string => {
    const face = view.faces.find((f) => f.key === wallKey(p.on)), faced = facedWallOf(p.on);
    if (!face || !faced) return kind(p.kind);
    return t('editor.electrical.pointName', { kind: kind(p.kind), wall: wall(face), left: length(faced.alongOf(p.along)), height: length(p.height) });
  };
  const note = (key: ElectricalPointFinding | ElectricalPointWarning) => t(`editor.electrical.note.${key}`);
  const refusal = (key: ElectricalRefusal) => (key.startsWith('ELECTRICAL_') ? t(`apiErrors.${key}`) : t(`editor.electrical.refused.${key}`));
  /** Tells the result of a step: the refusal, or how the chosen point (or point `id`) stands now. */
  const tell = (from: ElectricalSource, refused: ElectricalRefusal | null, id = useElectricalEdit.getState().selectedId): boolean => {
    useElectricalEdit.setState({ refused: refused && { refusal: refused, from }, ...(refused ? {} : { deleted: null }) });
    if (refused) electricalUi.say(refusal(refused));
    else {
      const { room, scene, products } = useEditorStore.getState();
      const view = room && scene && electricalView(room, scene, products), p = view && view.placed.find((q) => q.id === id);
      if (p) electricalUi.say([point(p, view), ...view.notes.get(p.id)!.map(note)].join('. '));
    }
    return refused === null;
  };
  return { t, unit, length, kind, wall, point, note, refusal, tell };
}
export type ElectricalTexts = ReturnType<typeof useElectricalTexts>;
