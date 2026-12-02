/**
 * AI-33 Phase 2, agent C: legacy adapter (design 4.4). Maps a `RelationGraph` to the `detectGroups` shape (`LayoutGroup[]`) where the
 * shapes fit. Documented losses:
 *   - reading groups are DROPPED (legacy has no reading group; its armchair / lamp / side table appear in no legacy group);
 *   - members without a legacy role are dropped (work-zone lamp / bookcase, a non-pendant light, a heuristic support surface);
 *   - with `legacyFocal: true` a focal bound only by template / scene context is dropped (legacy joins a focal only through an edge).
 * Kind -> type: seating->seating, dining->dining, work->desk, sleeping->bed. `viaEdge` = the member's provenance is user or llmRelation.
 * Members are ordered by ROLE_ORDER then id; groups by anchor footprint (desc) then anchor id, as in groups.ts.
 */
import { ROLE_ORDER, type GroupMember, type GroupRole, type LayoutGroup } from '../groups';
import { roleEntryOf } from './roles';
import type { GraphNode, RelationGraph, Role } from './types';

const lexical = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function legacyRole(kind: string, role: Role, node: GraphNode): GroupRole | undefined {
  const entry = node.confidence === 'registry' ? roleEntryOf(node.slug) : undefined;
  switch (role) {
    case 'viewerSeat': case 'conversationSeat': case 'readingSeat': return kind === 'seating' ? 'armchair' : undefined;
    case 'diningSeat': case 'workSeat': return kind === 'dining' || kind === 'work' ? 'seat' : undefined;
    case 'focal': return kind === 'seating' ? 'focal' : undefined;
    case 'floorCovering': return 'rug';
    case 'lighting': return entry?.lightingClass === 'pendant' ? 'pendant' : undefined;
    case 'supportSurface':
      if (entry?.supportClass === 'coffee' && kind === 'seating') return 'coffee';
      if (entry?.supportClass === 'side' && kind === 'seating') return 'side';
      if (entry?.supportClass === 'bedside' && kind === 'sleeping') return 'nightstand';
      return undefined;
    default: return undefined;
  }
}

export function toLayoutGroups(graph: RelationGraph, o: { legacyFocal?: boolean } = {}): LayoutGroup[] {
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  const roles = new Map(graph.roles.map((r) => [r.nodeId, r]));
  const out: { area: number; group: LayoutGroup }[] = [];
  for (const g of graph.groups) {
    if (!g.legacyType) continue;
    const anchor = g.anchorIds[0]!;
    const members: GroupMember[] = [];
    for (const m of g.members) {
      const node = nodes.get(m.nodeId);
      if (!node) continue;
      const role = legacyRole(g.kind, m.role, node);
      if (!role) continue;
      const provenance = roles.get(m.nodeId)?.provenance;
      const viaEdge = provenance === 'user' || provenance === 'llmRelation';
      if (role === 'focal' && o.legacyFocal && !viaEdge) continue;
      members.push({ id: m.nodeId, role, viaEdge });
    }
    members.sort((a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role] || lexical(a.id, b.id));
    out.push({ area: nodes.get(anchor)?.caps.area ?? 0, group: { type: g.legacyType, anchor, members } });
  }
  return out
    .sort((a, b) => (b.area - a.area > 1e-12 ? 1 : a.area - b.area > 1e-12 ? -1 : lexical(a.group.anchor, b.group.anchor)))
    .map((x) => x.group);
}
