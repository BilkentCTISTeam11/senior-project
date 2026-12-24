import { describe, expect, it } from 'vitest';
import { buildRooms, countFeedback, feedbackByItem, itemKey, MAX_PLAN_SVG_BYTES, PresentationSnapshotSchema, type RoomCostInput, svgRefusal } from './presentation.snapshot';
import { planSheetToSvg } from '@keyif/scene-engine';

const names = {
  roomName: (id: string) => `Room ${id}`,
  vendorName: (id: string) => `Vendor ${id}`,
  imageUrl: (id: string) => (id === 'p1' ? 'https://cdn/p1.webp' : null),
  runLabel: (kind: string | undefined) => `run ${kind}`,
};

const line = (productId: string, unitPrice: number, variantName: string | null = null) => ({
  productId,
  name: `Product ${productId}`,
  variantName,
  unitPrice,
  vendorId: 'v1',
});

const surface = (productId: string, target: string, total: number) => ({
  target,
  productId,
  name: `Paint ${productId}`,
  variantName: null,
  quantity: 4,
  unit: 'LITRE' as const,
  unitPrice: total / 4,
  total,
  vendorId: 'v2',
});

describe('buildRooms (D3)', () => {
  const cost: RoomCostInput = {
    roomId: 'r1',
    total: 1000,
    cost: {
      lines: [line('p1', 100), line('p1', 100), line('p1', 120), line('p2', 50, 'Oak'), line('p1', 100)],
      surfaceLines: [surface('s1', 'WALL', 80), surface('s1', 'WALL', 40), surface('s1', 'CEILING', 20)],
      configuredLines: [{ name: 'Base 60' }, { name: 'Base 60' }, { name: 'Tall 60' }],
      runLines: [{ kind: 'BASE' }],
    },
  };
  const [room] = buildRooms([cost], names);

  it('groups identical product lines into one item with a quantity and a total', () => {
    const p1 = room!.items.filter((i) => i.kind === 'product' && i.name === 'Product p1');
    expect(p1.map((i) => [i.quantity, i.unitPrice, i.total])).toEqual([
      [3, 100, 300],
      [1, 120, 120],
    ]);
    expect(p1[0]!.imageUrl).toBe('https://cdn/p1.webp');
    expect(p1[0]!.vendorName).toBe('Vendor v1');
  });

  it('keeps every finish line as its own item, also two of one product on one target', () => {
    const s = room!.items.filter((i) => i.kind === 'surface');
    expect(s).toHaveLength(3);
    expect(new Set(s.map((i) => i.key)).size).toBe(3);
    expect(s[0]).toMatchObject({ unit: 'LITRE', quantity: 4, total: 80 });
  });

  it('lists configured modules and runs as quote-only names, repeated ones counted', () => {
    expect(room!.quoteOnly).toEqual(['Base 60 × 2', 'Tall 60', 'run BASE']);
  });

  it('gives stable keys that differ by room', () => {
    const again = buildRooms([cost], names)[0]!;
    expect(again.items.map((i) => i.key)).toEqual(room!.items.map((i) => i.key));
    const other = buildRooms([{ ...cost, roomId: 'r2' }], names)[0]!;
    expect(other.items[0]!.key).not.toBe(room!.items[0]!.key);
    expect(itemKey(['a', null])).toHaveLength(22);
    expect(room!.name).toBe('Room r1');
  });
});

describe('svgRefusal (D5)', () => {
  const page = 'xmlns="http://www.w3.org/2000/svg" width="420mm" height="297mm" viewBox="0 0 420 297" xml:space="preserve"';
  const doc = (body: string, attrs = page) => `<svg ${attrs}>${body}</svg>`;
  const refusal = (svg: string) => svgRefusal(Buffer.from(svg));

  it.each([
    ['a path', doc('<path d="M 0 0 L 1.5 -1 A 2 2 0 0 1 3 3 Z" fill="#e8e8e8" stroke="none"/>')],
    ['an empty page', doc('\n')],
    ['an XML declaration and a byte order mark', `\uFEFF<?xml version="1.0" encoding="UTF-8"?>\n${doc('')}\n`],
    ['a name with a replacement character, an emoji and a zero-width space', doc('<text x="1" y="2">Kar\uFFFDyola 🛋️\u200B</text>')],
    ['words of any kind in escaped text', doc('<text x="1" y="2" fill="#000">Salon &lt;script&gt; onload=&quot;x&quot; javascript: url(https://a) &amp; ok</text>')],
  ])('accepts %s', (_name, svg) => {
    expect(refusal(svg)).toBeNull();
  });

  const bad: [string, string, string][] = [
    ['nothing', '', 'empty'],
    ['another document', '<html><svg/></html>', 'notSvg'],
    ['a document type', '<!DOCTYPE svg [<!ENTITY a "b">]><svg/>', 'notSvg'],
    ['another encoding', `<?xml version="1.0" encoding="utf-16"?>${doc('')}`, 'notSvg'],
    ['a style sheet instruction', `<?xml-stylesheet href="#a"?>${doc('')}`, 'notSvg'],
    ['a script', doc('<script>1</script>'), 'element'],
    ['a prefixed element', doc('<s:script>1</s:script>'), 'element'],
    ['a style', doc('<style>path{fill:red}</style>'), 'element'],
    ['foreign content', doc('<foreignObject/>'), 'element'],
    ['an image', doc('<image href="https://example.com/x.png"/>'), 'element'],
    ['a link', doc('<a href="#a"><path d="M 0 0"/></a>'), 'element'],
    ['an animation', doc('<set attributeName="fill" to="red"/>'), 'element'],
    ['a comment', doc('<!-- a -->'), 'element'],
    ['a CDATA section', doc('<![CDATA[a]]>'), 'element'],
    ['a nested page', doc(doc('')), 'element'],
    ['text outside a text element', doc('a'), 'element'],
    ['an element inside text', doc('<text x="1" y="2">a<tspan>b</tspan></text>'), 'element'],
    ['content after the page', `${doc('')}<svg/>`, 'element'],
    ['a page that is not closed', `<svg ${page}><path d="M 0 0"/>`, 'element'],
    ['an event handler', doc('<path d="M 0 0" onclick="a"/>'), 'attribute'],
    ['an event handler of the page', doc('', `${page} onload="a"`), 'attribute'],
    ['two unknown attributes', doc('<path data-a=">" d="M 0 0" onclick="a"/>'), 'attribute'],
    ['an unknown attribute after a wrong value', doc('<path d=">" onclick="a"/>'), 'attribute'],
    ['a single-quoted value', doc("<path d='M 0 0'/>"), 'attribute'],
    ['a slash after the name', doc('<path/onclick="a"/>'), 'element'],
    ['a style attribute', doc('<path d="M 0 0" style="fill:url(#a)"/>'), 'attribute'],
    ['a paint reference', doc('<path d="M 0 0" fill="url(#a)"/>'), 'attribute'],
    ['another namespace', doc('', 'xmlns="http://www.w3.org/1999/xhtml"'), 'attribute'],
    ['a second namespace', doc('', `${page} xmlns:x="http://www.w3.org/1999/xhtml"`), 'attribute'],
    ['a repeated attribute', doc('<path d="M 0 0" d="M 1 1"/>'), 'attribute'],
    ['an unknown entity', doc('<text x="1" y="2">&a;</text>'), 'text'],
    ['a bare ampersand', doc('<text x="1" y="2">a & b</text>'), 'text'],
    ['a control character', doc('<text x="1" y="2">a\u0001</text>'), 'text'],
  ];
  it.each(bad)('refuses %s', (_name, svg, reason) => {
    expect(refusal(svg)).toBe(reason);
  });

  it('refuses bytes that are not UTF-8, and a file over the limit', () => {
    expect(svgRefusal(Buffer.concat([Buffer.from('<svg>'), Buffer.from([0xff])]))).toBe('notUtf8');
    expect(svgRefusal(Buffer.concat([Buffer.from('<svg>'), Buffer.from([0xc0, 0xbc])]))).toBe('notUtf8');
    expect(svgRefusal(Buffer.alloc(MAX_PLAN_SVG_BYTES + 1, 32))).toBe('tooLarge');
  });

  it('reads the largest file quickly, accepted or not', () => {
    const one = '<path d="M 0 0 L 1 1" fill="none"/>';
    const body = one.repeat(Math.floor((MAX_PLAN_SVG_BYTES - 300) / one.length));
    const started = performance.now();
    expect(refusal(doc(body))).toBeNull();
    expect(refusal(doc(`${body}<a/>`))).toBe('element');
    expect(refusal(doc(`<path ${' '.repeat(MAX_PLAN_SVG_BYTES - 300)}`))).not.toBeNull();
    expect(refusal(doc(`<path d="${'0 '.repeat(MAX_PLAN_SVG_BYTES / 2 - 300)}`))).not.toBeNull();
    expect(performance.now() - started).toBeLessThan(5000);
  });
});

describe('feedbackByItem (D7)', () => {
  const at = (m: number) => new Date(Date.UTC(2026, 11, 14, 10, m));
  const rows = [
    { itemKey: 'a', kind: 'CHANGES_REQUESTED' as const, body: 'Daha açık renk', authorName: 'Ayşe', createdAt: at(1) },
    { itemKey: 'a', kind: 'APPROVED' as const, body: null, authorName: 'Ayşe', createdAt: at(3) },
    { itemKey: 'b', kind: 'COMMENT' as const, body: 'Bu ne zaman gelir?', authorName: null, createdAt: at(2) },
    { itemKey: 'c', kind: 'APPROVED' as const, body: null, authorName: null, createdAt: at(4) },
  ];

  it('takes the latest approval or change request as the status, in any input order', () => {
    const f = feedbackByItem([...rows].reverse());
    expect(f.get('a')).toMatchObject({ status: 'APPROVED', statusAt: at(3).toISOString() });
    expect(f.get('a')!.comments.map((c) => c.body)).toEqual(['Daha açık renk']);
    expect(f.get('b')).toMatchObject({ status: null });
    expect(countFeedback(f)).toEqual({ approved: 2, changesRequested: 0, comments: 2 });
  });
});

describe('svgRefusal on a real v1-4 sheet (PRO-V1-5 D5)', () => {
  it('accepts what planSheetToSvg writes, Turkish text included', () => {
    const svg = planSheetToSvg({
      width: 420,
      height: 297,
      items: [
        { kind: 'path', d: 'M 10 10 L 410 10 L 410 287 Z', stroke: { width: 0.35, dash: [2, 1] } },
        { kind: 'path', d: 'M 20 20 L 30 20 L 30 30 Z', fill: '#000' },
        { kind: 'text', text: 'Mobilya planı – Zemin kat <onload="x">', at: [20, 40], size: 2.5, anchor: 'start', rotation: 0.5 },
      ],
    } as Parameters<typeof planSheetToSvg>[0]);
    expect(svgRefusal(Buffer.from(svg))).toBeNull();
  });
});

describe('off-platform products in a snapshot (PRO-V1-8)', () => {
  const external = {
    lines: [
      { productId: 'external:a', name: 'Mermer sehpa', quantity: 2, unitPrice: 1500.5, total: 3001 },
      { productId: 'external:b', name: 'Antika ayna', quantity: 3, unitPrice: null, total: null },
      { productId: 'external:c', name: null, quantity: 1, unitPrice: null, total: null },
    ],
    subtotal: 3001, unpricedCount: 4,
  };
  const cost: RoomCostInput = { roomId: 'r1', total: 100, cost: { lines: [line('p1', 100)], surfaceLines: [], configuredLines: [], external } };
  const [room] = buildRooms([cost], { ...names, externalImageUrl: (id) => (id === 'external:a' ? 'https://cdn/copy.webp' : null) });

  it('adds them as items of their own, without a vendor or a row id, and adds their sum to the room', () => {
    expect(room!.total).toBe(3101);
    expect(room!.items.map((i) => [i.name, i.vendorName, i.external, i.quantity, i.unitPrice, i.total, i.priceMissing, i.imageUrl])).toEqual([
      ['Product p1', 'Vendor v1', undefined, 1, 100, 100, undefined, 'https://cdn/p1.webp'],
      ['Mermer sehpa', '', true, 2, 1500.5, 3001, undefined, 'https://cdn/copy.webp'],
      ['Antika ayna', '', true, 3, 0, 0, true, null],
      ['', '', true, 1, 0, 0, true, null],
    ]);
    expect(JSON.stringify(room)).not.toContain('external:');
    expect(new Set(room!.items.map((i) => i.key)).size).toBe(4);
  });

  it('parses with and without the new fields, and a room without them is built as before', () => {
    const base = { v: 1, currency: 'TRY', total: 3101, homeName: 'E', setName: 'S', renders: [], plans: [], rooms: [room] };
    expect(PresentationSnapshotSchema.parse({ ...base, unpricedCount: 4 })).toMatchObject({ unpricedCount: 4, rooms: [{ items: [{}, { external: true }, { priceMissing: true }, {}] }] });
    const [plain] = buildRooms([{ roomId: 'r1', total: 100, cost: { lines: [line('p1', 100)], surfaceLines: [], configuredLines: [] } }], names);
    expect(Object.keys(plain!.items[0]!)).not.toContain('external');
    expect(PresentationSnapshotSchema.parse({ ...base, rooms: [plain] })).not.toHaveProperty('unpricedCount');
  });
});
