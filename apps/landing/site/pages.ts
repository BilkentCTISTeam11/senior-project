// The three audience pages (handoff §2.2; layout and copy from design/{Main,Studio,Satici}.dc.html). Each returns the
// <main> content; layout.ts wraps it. Pricing renders only with LANDING_SHOW_PRICING (D8); the vendor page has none (D9).
import { attrs, esc } from './html.ts';
import { ctaLink, hid, type PageContext } from './layout.ts';
import { type ShotIndex, picture } from './shots.ts';

export interface PageInput extends PageContext {
  shots: ShotIndex;
  /** Rendered VSL slot (site/vsl.ts). */
  vsl: string;
}

type ShotId = keyof PageInput['t']['shots'];

function shot(
  input: PageInput,
  id: ShotId,
  extra: {
    eager?: boolean;
    className?: string;
    hidden?: boolean;
    data?: Record<string, string>;
  } = {},
): string {
  return picture(id, input.shots, {
    label: input.t.shots[id],
    pendingText: input.t.common.shotPending,
    ...extra,
  });
}

const PLAY_ICON =
  '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24"><polygon points="6 4 20 12 6 20" fill="currentColor"/></svg>';
const CHECK_ICON =
  '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>';

const FEATURE_ICONS = [
  '<path d="M3 21V9l9-6 9 6v12H3z"/><path d="M9 21v-6h6v6"/>',
  '<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/>',
  '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  '<rect x="3" y="9" width="18" height="8" rx="2"/><path d="M6 9V6h12v3M5 17v2M19 17v2"/>',
];

function watchLink(label: string, className: string): string {
  return `<a${attrs({ class: className, href: '#video' })}>${PLAY_ICON}${esc(label)}</a>`;
}

function videoSection(input: PageInput, heading: string | null): string {
  const label = heading ?? input.t.common.vsl.label;
  return (
    `<section id="video" class="section wrap"${attrs({ 'aria-labelledby': hid('video') })}>` +
    `<h2${attrs({ id: hid('video'), class: heading ? 'h2' : 'visually-hidden' })}>${esc(label)}</h2>` +
    input.vsl +
    `</section>`
  );
}

export function homeownerPage(input: PageInput): string {
  const t = input.t.homeowner;
  const c = input.t.common;
  const pricing = input.flags.showPricing
    ? `<section class="section wrap"${attrs({ 'aria-labelledby': hid('pricing') })}>` +
      `<h2 class="h2"${attrs({ id: hid('pricing') })}>${esc(t.pricingHeading)}</h2>` +
      `<ul class="plans">` +
      t.plans
        .map(
          (p, i) =>
            `<li${attrs({ class: i === 1 ? 'plan plan--dark' : 'plan' })}><h3>${esc(p.name)}</h3>` +
            `<p class="plan__price">${esc(p.price)}<span>${esc(` ${c.pricing.perMonth}`)}</span></p><p class="plan__detail">${esc(p.detail)}</p></li>`,
        )
        .join('') +
      `</ul><p class="fineprint">${esc(c.pricing.vat)}</p></section>`
    : '';
  return [
    `<section class="hero hero--center wrap"${attrs({ 'aria-labelledby': hid('hero') })}>`,
    `<h1 class="display"${attrs({ id: hid('hero') })}>${esc(t.h1)}</h1>`,
    `<p class="lead">${esc(t.lead)}</p>`,
    `<div class="actions">${ctaLink(input, 'primary', 'btn btn--primary btn--large')}${watchLink(t.watch, 'btn btn--outline btn--large')}</div>`,
    `</section>`,
    `<section class="section section--tight wrap"${attrs({ 'aria-label': `${t.day} / ${t.night}` })}>`,
    `<div class="daynight" data-daynight>`,
    shot(input, 'H1', { eager: true, className: 'daynight__shot', data: { light: 'day' } }),
    shot(input, 'H2', { className: 'daynight__shot', hidden: true, data: { light: 'night' } }),
    `<p class="chip">${CHECK_ICON}${esc(t.fitChip)}</p>`,
    `<div class="toggle js-only" role="group"${attrs({ 'aria-label': t.light })}>`,
    `<button type="button" aria-pressed="true" data-light="day">${esc(t.day)}</button>`,
    `<button type="button" aria-pressed="false" data-light="night">${esc(t.night)}</button>`,
    `</div></div></section>`,
    videoSection(input, t.videoHeading),
    `<section class="section wrap"${attrs({ 'aria-labelledby': hid('steps') })}>`,
    `<h2 class="h2"${attrs({ id: hid('steps') })}>${esc(t.stepsHeading)}</h2>`,
    `<ol class="grid grid--3 steps">`,
    (['H3', 'H4', 'H5'] as const)
      .map(
        (id, i) =>
          `<li class="step">${shot(input, id)}<h3>${esc(t.steps[i]!.title)}</h3><p>${esc(t.steps[i]!.text)}</p></li>`,
      )
      .join(''),
    `</ol></section>`,
    `<section class="section wrap"${attrs({ 'aria-labelledby': hid('before-after') })}>`,
    `<h2 class="h2"${attrs({ id: hid('before-after') })}>${esc(t.beforeAfterHeading)}</h2>`,
    `<div class="grid grid--2">`,
    `<figure class="tagged">${shot(input, 'H6')}<figcaption class="tag tag--ink">${esc(t.before)}</figcaption></figure>`,
    `<figure class="tagged">${shot(input, 'H7')}<figcaption class="tag tag--emerald">${esc(t.after)}</figcaption></figure>`,
    `</div></section>`,
    `<section class="section wrap"${attrs({ 'aria-labelledby': hid('features') })}>`,
    `<h2 class="visually-hidden"${attrs({ id: hid('features') })}>${esc(t.featuresLabel)}</h2>`,
    `<ul class="features">`,
    t.features
      .map(
        (f, i) =>
          `<li class="feature"><svg aria-hidden="true" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">${FEATURE_ICONS[i]}</svg><h3>${esc(f)}</h3></li>`,
      )
      .join(''),
    `</ul></section>`,
    `<section class="section wrap"${attrs({ 'aria-labelledby': hid('catalog') })}>`,
    `<h2 class="h2"${attrs({ id: hid('catalog') })}>${esc(t.catalogHeading)}</h2>`,
    `<ul class="grid grid--3 catalog">`,
    ([1, 2, 3, 4, 5, 6] as const).map((n) => `<li>${shot(input, `H8-${n}`)}</li>`).join(''),
    `</ul></section>`,
    pricing,
    `<section class="section wrap"${attrs({ 'aria-labelledby': hid('final') })}>`,
    `<div class="final final--emerald">`,
    `<h2${attrs({ id: hid('final') })}>${esc(t.finalHeading)}</h2>`,
    ctaLink(input, 'primary', 'btn btn--light btn--large'),
    `</div></section>`,
  ].join('\n');
}

export function studioPage(input: PageInput): string {
  const t = input.t.studio;
  const c = input.t.common;
  const tile = (id: 'S2' | 'S3' | 'S4' | 'S5' | 'S6', cls: string) =>
    `<li${attrs({ class: `tile ${cls}` })}>${shot(input, id, { className: 'tile__shot' })}<h3>${esc(t.tiles[id])}</h3></li>`;
  const pricing = input.flags.showPricing
    ? `<section class="section wrap"${attrs({ 'aria-labelledby': hid('pricing') })}>` +
      `<div class="studio-plan"><div><h2${attrs({ id: hid('pricing') })}>${esc(t.plan.name)}</h2><p>${esc(t.plan.detail)}</p></div>` +
      `<p class="plan__price">${esc(t.plan.price)}<span>${esc(` ${c.pricing.perMonth}`)}</span></p></div>` +
      `<p class="fineprint">${esc(c.pricing.vat)}</p></section>`
    : '';
  return [
    `<section class="hero hero--split wrap"${attrs({ 'aria-labelledby': hid('hero') })}>`,
    `<div class="hero__text">`,
    `<p class="eyebrow">${esc(t.eyebrow)}</p>`,
    `<h1 class="display"${attrs({ id: hid('hero') })}>${esc(t.h1)}</h1>`,
    `<p class="lead">${esc(t.lead)}</p>`,
    `<div class="actions">${ctaLink(input, 'primary', 'btn btn--light btn--large')}${watchLink(t.watch, 'btn btn--outline btn--large')}</div>`,
    `</div>`,
    shot(input, 'S1', { eager: true, className: 'hero__shot' }),
    `</section>`,
    `<section class="section section--mid wrap"${attrs({ 'aria-label': t.toolsLabel })}>`,
    `<ul class="tools">${t.tools.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>`,
    `</section>`,
    videoSection(input, null),
    `<section class="section wrap"${attrs({ 'aria-labelledby': hid('bento') })}>`,
    `<h2 class="h2"${attrs({ id: hid('bento') })}>${esc(t.bentoHeading)}</h2>`,
    `<ul class="bento">`,
    tile('S2', 'tile--wide'),
    tile('S3', 'tile--narrow'),
    tile('S4', 'tile--third'),
    tile('S5', 'tile--third'),
    tile('S6', 'tile--third'),
    `</ul></section>`,
    pricing,
    `<section class="section wrap final final--plain"${attrs({ 'aria-labelledby': hid('final') })}>`,
    `<h2${attrs({ id: hid('final') })}>${esc(t.finalHeading)}</h2>`,
    ctaLink(input, 'primary', 'btn btn--light btn--large'),
    `</section>`,
  ].join('\n');
}

export function vendorPage(input: PageInput): string {
  const t = input.t.vendor;
  return [
    `<section class="hero hero--vendor wrap"${attrs({ 'aria-labelledby': hid('hero') })}>`,
    `<div class="hero__row">`,
    `<h1 class="display"${attrs({ id: hid('hero') })}>${esc(t.h1)}</h1>`,
    `<div class="hero__side"><p class="lead">${esc(t.lead)}</p>`,
    `<div class="actions">${ctaLink(input, 'primary', 'btn btn--ink')}${watchLink(t.watch, 'btn btn--outline')}</div></div>`,
    `</div>`,
    `<div class="grid grid--2">`,
    `<figure class="tagged">${shot(input, 'V1', { eager: true })}<figcaption class="tag tag--white">${esc(t.storeTag)}</figcaption></figure>`,
    `<figure class="tagged">${shot(input, 'V2', { eager: true })}<figcaption class="tag tag--emerald">${esc(t.homeTag)}</figcaption></figure>`,
    `</div></section>`,
    videoSection(input, null),
    `<section class="section wrap"${attrs({ 'aria-labelledby': hid('steps') })}>`,
    `<h2 class="h2"${attrs({ id: hid('steps') })}>${esc(t.stepsHeading)}</h2>`,
    `<ol class="grid grid--3 cards">`,
    (['V3', 'V4', 'V5'] as const)
      .map(
        (id, i) =>
          `<li class="card">${shot(input, id)}<h3>${esc(t.steps[i]!)}</h3><p>${esc(t.stepTexts[i]!)}</p></li>`,
      )
      .join(''),
    `</ol></section>`,
    `<section class="section wrap"${attrs({ 'aria-labelledby': hid('benefits') })}>`,
    `<h2 class="visually-hidden"${attrs({ id: hid('benefits') })}>${esc(t.benefitsLabel)}</h2>`,
    `<ul class="benefits">`,
    t.benefits.map((b) => `<li><h3>${esc(b.title)}</h3><p>${esc(b.text)}</p></li>`).join(''),
    `</ul></section>`,
    `<section class="section wrap final final--plain"${attrs({ 'aria-labelledby': hid('final') })}>`,
    `<h2${attrs({ id: hid('final') })}>${esc(t.finalHeading)}</h2>`,
    `<p class="lead">${esc(t.finalLead)}</p>`,
    ctaLink(input, 'primary', 'btn btn--ink btn--large'),
    `</section>`,
  ].join('\n');
}
