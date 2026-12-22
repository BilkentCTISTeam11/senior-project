// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LIGHT_TYPE_ALLOWED_PROFILES } from '@keyif/scene-engine';
import i18n from '../i18n';
import { LightProfileFields, type LightProfileFormValue } from './LightProfileFields';
import { type FixtureType } from './products.api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('S7-02 LightProfileFields (vendor product form)', () => {
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(async () => {
    await i18n.changeLanguage('tr');
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function renderFields(fixtureType: FixtureType, initial: LightProfileFormValue = { lightType: '', profileId: '', lumens: '', cct: '' }) {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    function Harness() {
      const [val, setVal] = useState(initial);
      return (
        <QueryClientProvider client={qc}>
          <LightProfileFields
            fixtureType={fixtureType}
            value={val}
            customIes={null}
            onChange={setVal}
          />
          <output data-testid="state">{JSON.stringify(val)}</output>
        </QueryClientProvider>
      );
    }
    act(() => root.render(<Harness />));
  }

  it('shows subtype + allowed profiles for SPOT and resets incompatible profile when subtype changes', () => {
    renderFields('SPOT', { lightType: 'spot', profileId: 'spot-24', lumens: '', cct: '' });
    const selects = container.querySelectorAll('select');
    expect(selects).toHaveLength(2);

    const subtypeSelect = selects[0]!;
    const profileSelect = selects[1]!;
    expect([...profileSelect.options].slice(1).map((o) => o.value)).toEqual([...LIGHT_TYPE_ALLOWED_PROFILES.spot]);

    // Switch subtype from spot -> downlight (spot-24 is not allowed in downlight -> reset to '')
    act(() => {
      subtypeSelect.value = 'downlight';
      subtypeSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const nextState = JSON.parse(container.querySelector('[data-testid="state"]')!.textContent!) as LightProfileFormValue;
    expect(nextState.lightType).toBe('downlight');
    expect(nextState.profileId).toBe('');
    expect([...container.querySelectorAll('select')[1]!.options].slice(1).map((o) => o.value)).toEqual([
      ...LIGHT_TYPE_ALLOWED_PROFILES.downlight,
    ]);
  });

  it('hides subtype select for 1:1 fixture types like FLOOR_LAMP and shows only allowed profiles', () => {
    renderFields('FLOOR_LAMP');
    const selects = container.querySelectorAll('select');
    expect(selects).toHaveLength(1);
    expect([...selects[0]!.options].slice(1).map((o) => o.value)).toEqual([...LIGHT_TYPE_ALLOWED_PROFILES['floor-lamp']]);
  });
});
