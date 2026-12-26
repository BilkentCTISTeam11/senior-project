import { designOf } from './effectiveRoom';
import { formatLength, type LengthUnit } from './length';
import { PLAN_EXPORT_NOTICE, PLAN_EXPORT_TOLERANCE_NOTE } from './planCommon';
import { leftOutNotes, OPENING_NAME, pageLeftOutNotes, refusedOnWall, tally } from './planUnfoldingLeftOut';
import type { UnfoldingSubject, UnfoldingView, WallUnfoldingInput } from './wallUnfolding';

/** PRO-V2-13: the notes of an unfolding (§5, §6), of one wall or of the walls of one page (§14.5). Pure. */

/** The kinds of opening marks that are drawn. */
export type OpeningMark = 'HINGE' | 'ARROW' | 'UNKNOWN';
/** Of a file of several walls. `paged`: it has several pages; `neighbours`: arrows beside the names of the walls show what is next to them. */
export interface UnfoldingFile { paged: boolean; neighbours: boolean }

/** `views`: the walls on the page; `file` is null for the file of one wall. */
export function unfoldingNotes(input: WallUnfoldingInput, views: readonly UnfoldingView[], numbers: ReadonlyMap<string, number>, unit: LengthUnit, marks: ReadonlySet<OpeningMark> | null, file: UnfoldingFile | null = null): string[] {
  const { room, scene } = input, notes: string[] = [], modules = views.flatMap((v) => v.subjects.filter((s) => s.module));
  const onFace = ({ wall }: UnfoldingView): boolean => typeof wall !== 'number', roomWalls = views.filter((v) => !onFace(v));
  /** Among several walls a note about one of them begins with its name. */
  const about = (view: UnfoldingView, text: string): string => (file ? `${view.name}: ${text.charAt(0).toLocaleLowerCase('tr')}${text.slice(1)}` : text);
  const which = (found: readonly UnfoldingSubject[]): string => [...new Set(found.filter((s) => s.seen === 'DRAWN').map((s) => numbers.get(s.id)!))].sort((a, b) => a - b).join(', ');
  const listed = (start: string, found: readonly UnfoldingSubject[]) => { const text = which(found); if (text) notes.push(`${start}: ${text}.`); };
  for (const v of views) listed(about(v, 'Dönük duran ürün, görünen genişliğiyle çizildi'), v.subjects.filter((s) => s.turned));
  for (const v of views) listed(about(v, 'Dik olmayan köşedeki modül yalnız dış hattıyla ve görünen genişliğiyle çizildi'), v.subjects.filter((s) => s.module && s.outlineOnly));
  listed('Parçaları hesaplanamayan modül yalnız dış hattıyla çizildi', modules.filter((s) => !s.module!.built && !s.outlineOnly));
  for (const v of views) for (const j of v.jogs) {
    const start = `${file ? v.name : 'Duvar'} ${j.side === 'left' ? 'sol' : 'sağ'} uçta`, next = `(Duvar ${j.wallIndex + 1})`, apart = views.some((x) => x.wall === j.wallIndex) ? '' : '; o parça ayrı paftadadır';
    notes.push(j.offset === 0 ? `${start} aynı hizada sürüyor ${next}.` : `${start} ${formatLength(Math.abs(j.offset), 'cm', 'tr')} cm ${j.offset > 0 ? 'önde' : 'geride'} sürüyor ${next}${apart}.`);
  }
  for (const v of views) {
    const closed = v.openings.filter((o) => o.faces.length === 0).map((o) => `${OPENING_NAME[o.kind].toLocaleLowerCase('tr')} ${[o.u[1] - o.u[0], o.y[1] - o.y[0]].map((x) => formatLength(x, unit, 'tr')).join('/')}`);
    if (closed.length > 0) notes.push(`${about(v, 'Tamamen kapalı kaldığı için görünmeyen açıklık')}: ${tally(closed)}.`);
  }
  notes.push(...(file ? pageLeftOutNotes(views.map((v) => ({ ...v, face: onFace(v) })), file.paged) : views.flatMap((v) => leftOutNotes(v.leftOut, onFace(v)))));
  const refused = refusedOnWall(scene.designZones ?? [], designOf(room).conflicts, views.flatMap(({ wall }) => (typeof wall === 'number' ? (room.walls?.[wall]?.id ?? []) : []))).sort();
  if (refused.length > 0) notes.push(`Tasarımda olup uygulanamayan, çizilmeyen: ${[...new Set(refused)].map((n) => `${refused.filter((x) => x === n).length} ${n}`).join(', ')}.`);

  const [first] = views, side = first && typeof first.wall !== 'number' ? first.wall.side : null;
  const standing = [
    `${views.length > 1 ? 'Duvarların karşıdan' : side ? `Bölmenin ${side} yüzünün` : 'Duvarın içeriden'} görünüşü. Ölçüler ${unit}, kotlar metre; kotlar bu odanın bitmiş zemininden.`,
    ...(file?.neighbours ? ['Duvar adının yanındaki ok, o uçtaki komşu duvarı gösterir.'] : []),
    ...views.flatMap((v) => (v.hangingFrom === undefined ? [] : [file ? `${v.name}: tavandan sarkar; alt kenarının altı açıktır.` : 'Bölme tavandan sarkar; alt kenarının altı açıktır.'])),
    ...(modules.length === 0 ? [] : !marks ? ['Kulplar ve kapakların açılış yönleri gösterilmedi.'] : [
      'Kulplar gösterilmedi.',
      // What is explained is what is drawn: the lines with the question mark, the question mark alone, or neither.
      `${marks.has('HINGE') ? 'Kesikli çizgiler modül kapağının menteşeli kenarında birleşir; ? : menteşe yönü belli değil. ' : marks.has('UNKNOWN') ? '? : menteşe yönü belli değil. ' : ''}İşaretsiz modül yüzü çekmecedir ya da sabittir. Cihazların, hazır ürünlerin ve yalnız dış hattıyla çizilen modüllerin açılışı gösterilmedi.`,
      ...(marks.has('ARROW') ? [`${file?.neighbours ? 'Kapaktaki ok' : 'Ok'}: sürgülü panelin açıldığı yön.`] : []),
    ]),
    // Behind an interior wall is the same room.
    `Kaplama ve derzler adlandırılmadı.${roomWalls.length === 0 ? '' : views.length > 1 ? ' Oda duvarlarının arkasındaki odaların açıklıkları denetlenmedi.' : ' Duvarın arkasındaki odanın açıklıkları denetlenmedi.'}`,
    ...(views.some((v) => v.existing.length > 0) ? [marks?.has('HINGE') ? 'M: taramadaki mevcut eşya; kesikli dış hattı kapak işareti değildir.' : 'M: taramadaki mevcut eşya, kesikli çizgi.'] : []),
    ...(views.some((v) => v.subjects.some((s) => s.seen !== 'HIDDEN')) ? [
      `Lejanttaki ölçüler tam santimetreye yuvarlanmıştır; numaralar bu ${file ? 'dosyaya' : 'paftaya'} aittir, mobilya planındakilerden farklı olabilir.`,
      ...(file?.paged ? ['Numaralar bütün sayfalarda aynıdır; birden çok sayfada görünen ürün her birinde sayılır.'] : []),
    ] : []),
  ];
  return [PLAN_EXPORT_NOTICE, PLAN_EXPORT_TOLERANCE_NOTE, ...standing, ...notes];
}
