import { describe, expect, it } from 'vitest';
import i18n from '../../i18n';
import { layerIssueCm, layerIssueText, zoneNoticeText } from '../designZones/zoneText';
import { issueText } from '../issues';

/** LV-8k: the niche limit text carries the wall's own number (metres in the issue details, centimetres in the text). */
describe('WALL_ZONE_NICHE_TOO_DEEP text', () => {
  it('layerIssueCm turns the metres of the details into centimetres', () => {
    expect(layerIssueCm({ niche: 0.25, max: 0.23 })).toEqual({ nicheCm: 25, maxCm: 23 });
    expect(layerIssueCm({ max: 0.08 })).toEqual({ maxCm: 8 });
    expect(layerIssueCm(undefined)).toEqual({});
    expect(layerIssueCm({ max: 'x' })).toEqual({});
  });
  it('a notice with the live limit reads it in both languages (8 cm default wall, 23 cm on a 25 cm wall)', async () => {
    for (const [lang, word] of [['tr', 'daha derin olamaz'], ['en', 'cannot be deeper']] as const) {
      await i18n.changeLanguage(lang);
      const t = i18n.t.bind(i18n);
      expect(zoneNoticeText(t, { code: 'WALL_ZONE_NICHE_TOO_DEEP', params: { niche: 0.12, max: 0.08 } })).toContain('(8 cm)');
      const deep = zoneNoticeText(t, { code: 'WALL_ZONE_NICHE_TOO_DEEP', params: { niche: 0.3, max: 0.23 } });
      expect(deep).toContain('(23 cm)');
      expect(deep).toContain(word);
      expect(deep).not.toContain('{{');
    }
    await i18n.changeLanguage('tr');
  });

  it('every renderer is safe: with no limit in the details the text still never prints the placeholder', async () => {
    for (const lang of ['tr', 'en']) {
      await i18n.changeLanguage(lang);
      const t = i18n.t.bind(i18n);
      expect(layerIssueText(t, 'WALL_ZONE_NICHE_TOO_DEEP', undefined, 'x')).not.toContain('{{');
      expect(layerIssueText(t, 'WALL_ZONE_NICHE_TOO_DEEP', {}, 'x')).toContain('(8 cm)');
      expect(zoneNoticeText(t, { code: 'WALL_ZONE_NICHE_TOO_DEEP' })).not.toContain('{{');
      expect(issueText(t as never, { code: 'WALL_ZONE_NICHE_TOO_DEEP', severity: 'BLOCK', itemIds: [], message: 'm' } as never)).not.toContain('{{');
    }
    await i18n.changeLanguage('tr');
  });
});
