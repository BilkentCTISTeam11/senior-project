import { LngLatBounds, Map as MapLibreMap, Marker, NavigationControl } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import {
  Check,
  ChevronDown,
  LayoutGrid,
  MapPin,
  Navigation,
  Store,
  X,
  type LucideIcon,
} from 'lucide-react';
import {
  forwardRef,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { useAllMapLocations, useMapLocations } from '../catalog/catalog.api';
import { useCategoryTree } from '../catalog/categories.api';
import { Chip } from '../components/ui/Chip';
import { cn } from '../lib/cn';
import { PageHeader } from '../components/ui/PageHeader';
import { MAP_STYLE_URL } from '../geo/mapStyle';
import { cityWithStores } from '../geo/locationForCity';

const TURKEY_CENTER: [number, number] = [32.85, 39.0];
const foldCity = (value: string) => value.trim().toLocaleLowerCase('tr');
const markerClass = (selected: boolean, dimmed: boolean) =>
  selected
    ? 'size-8 rounded-full border-[3px] border-white bg-emerald-500 shadow-lg'
    : dimmed
      ? 'size-6 rounded-full border-2 border-white bg-ink-500 opacity-40 shadow-md'
      : 'size-7 rounded-full border-2 border-white bg-emerald-500 shadow-md';
const markerVisualClasses = [
  'size-6',
  'size-7',
  'size-8',
  'rounded-full',
  'border-2',
  'border-[3px]',
  'border-white',
  'bg-ink-500',
  'bg-emerald-500',
  'opacity-40',
  'shadow-md',
  'shadow-lg',
];

interface MarkerRecord {
  marker: Marker;
  element: HTMLButtonElement;
}

/** Store finder: labelled filters, persistent markers and a responsive store list. */
export function MapPage() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const city = params.get('city') ?? undefined;
  const category = params.get('category') ?? undefined;
  const vendor = params.get('vendor') ?? undefined;
  const locationId = params.get('location') ?? undefined;
  const allLocations = useAllMapLocations();
  // City, vendor and selected store stay client-side. Only category requires the server's product relation.
  const categoryLocations = useMapLocations({ category });
  const categories = useCategoryTree();
  const [deepLinkId] = useState(() => locationId);
  const [mapFailed, setMapFailed] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const markerRecords = useRef(new Map<string, MarkerRecord>());
  const listItems = useRef(new Map<string, HTMLLIElement>());
  const citySelectRef = useRef<HTMLButtonElement>(null);
  const vendorSelectRef = useRef<HTMLButtonElement>(null);
  const categorySelectRef = useRef<HTMLButtonElement>(null);
  const selectedIdRef = useRef(locationId);
  const handlers = useRef({ select: (_id: string) => {} });

  const setParam = useCallback(
    (key: string, value?: string) => {
      setParams(
        (previous) => {
          const next = new URLSearchParams(previous);
          if (value) next.set(key, value);
          else next.delete(key);
          return next;
        },
        { replace: true },
      );
    },
    [setParams],
  );
  const selectLocation = useCallback((id: string) => setParam('location', id), [setParam]);

  useEffect(() => {
    handlers.current.select = selectLocation;
    selectedIdRef.current = locationId;
  }, [locationId, selectLocation]);

  const cityOptions = useMemo(() => {
    const options = new Map<string, { name: string; count: number }>();
    for (const location of allLocations.data ?? []) {
      const key = foldCity(location.city);
      const current = options.get(key);
      if (current) current.count += 1;
      else options.set(key, { name: location.city.trim(), count: 1 });
    }
    return [...options.values()].sort((a, b) => a.name.localeCompare(b.name, 'tr'));
  }, [allLocations.data]);

  const vendorOptions = useMemo(() => {
    const options = new Map<string, { slug: string; name: string; count: number }>();
    for (const location of allLocations.data ?? []) {
      const current = options.get(location.vendor.slug);
      if (current) current.count += 1;
      else
        options.set(location.vendor.slug, {
          slug: location.vendor.slug,
          name: location.vendor.companyName,
          count: 1,
        });
    }
    return [...options.values()].sort((a, b) => a.name.localeCompare(b.name, 'tr'));
  }, [allLocations.data]);

  const categoryOptions = useMemo(
    () => categories.data?.filter((item) => item.productCount > 0) ?? [],
    [categories.data],
  );
  const sourceLocations = category ? categoryLocations.data : allLocations.data;
  const visibleLocations = useMemo(() => {
    const canonicalCity = cityWithStores(
      city,
      cityOptions.map((option) => option.name),
    );
    if (city && !canonicalCity) return [];
    return (sourceLocations ?? []).filter(
      (location) =>
        (!canonicalCity || foldCity(location.city) === foldCity(canonicalCity)) &&
        (!vendor || location.vendor.slug === vendor),
    );
  }, [city, cityOptions, sourceLocations, vendor]);

  const orderedLocations = useMemo(() => {
    if (!deepLinkId) return visibleLocations;
    const selectedIndex = visibleLocations.findIndex((location) => location.id === deepLinkId);
    if (selectedIndex <= 0) return visibleLocations;
    return [
      visibleLocations[selectedIndex]!,
      ...visibleLocations.slice(0, selectedIndex),
      ...visibleLocations.slice(selectedIndex + 1),
    ];
  }, [deepLinkId, visibleLocations]);

  const selectedLocation = visibleLocations.find((location) => location.id === locationId);
  const selectedVendor = vendorOptions.find((option) => option.slug === vendor);
  const selectedCategory = categoryOptions.find((option) => option.slug === category);
  const title =
    vendor && selectedVendor
      ? t('map.vendorTitle', { companyName: selectedVendor.name })
      : t('map.title');
  const subtitle = city
    ? t('map.subtitleCity', { city, count: visibleLocations.length })
    : t('map.subtitleAll', { count: visibleLocations.length });
  const definitiveLocationsReady =
    Boolean(allLocations.data) &&
    (!category || (Boolean(categoryLocations.data) && !categoryLocations.isPlaceholderData));
  const loading = allLocations.isPending || (Boolean(category) && categoryLocations.isPending);

  useEffect(() => {
    if (!locationId || !definitiveLocationsReady || selectedLocation) return;
    // URL selection must not point at a store removed by a city/vendor/category filter.
    setParam('location');
  }, [definitiveLocationsReady, locationId, selectedLocation, setParam]);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const records = markerRecords.current;
    try {
      const map = new MapLibreMap({
        container: containerRef.current,
        style: MAP_STYLE_URL,
        center: TURKEY_CENTER,
        zoom: 5.2,
        attributionControl: { compact: true },
      });
      map.addControl(new NavigationControl({ showCompass: false }), 'top-right');
      mapRef.current = map;
    } catch {
      // The store list remains fully usable when WebGL is unavailable.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setMapFailed(true);
    }
    return () => {
      for (const { marker } of records.values()) marker.remove();
      records.clear();
      mapRef.current?.remove();
      mapRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    for (const { marker } of markerRecords.current.values()) marker.remove();
    markerRecords.current.clear();
    if (visibleLocations.length === 0) return;
    const bounds = new LngLatBounds();
    for (const location of visibleLocations) {
      const selected = location.id === selectedIdRef.current;
      const element = document.createElement('button');
      element.type = 'button';
      element.dataset.storeMarker = location.id;
      element.className = `cursor-pointer ${markerClass(selected, Boolean(selectedIdRef.current) && !selected)}`;
      element.setAttribute('aria-pressed', String(selected));
      element.setAttribute(
        'aria-label',
        t('map.selectStore', { vendor: location.vendor.companyName, store: location.name }),
      );
      element.addEventListener('click', () => handlers.current.select(location.id));
      const marker = new Marker({ element })
        .setLngLat([location.longitude, location.latitude])
        .addTo(map);
      markerRecords.current.set(location.id, { marker, element });
      bounds.extend([location.longitude, location.latitude]);
    }
    const deepLinked = visibleLocations.find((location) => location.id === selectedIdRef.current);
    if (deepLinked) {
      map.flyTo({ center: [deepLinked.longitude, deepLinked.latitude], zoom: 14, duration: 0 });
    } else {
      map.fitBounds(bounds, { padding: 60, maxZoom: 13, duration: 500 });
    }
  }, [t, visibleLocations]);

  useEffect(() => {
    const hasSelection = Boolean(locationId);
    for (const [id, { element }] of markerRecords.current) {
      const selected = id === locationId;
      element.classList.remove(...markerVisualClasses);
      element.classList.add(...markerClass(selected, hasSelection && !selected).split(' '));
      element.setAttribute('aria-pressed', String(selected));
    }
    if (!selectedLocation) return;
    mapRef.current?.flyTo({
      center: [selectedLocation.longitude, selectedLocation.latitude],
      zoom: 14,
      duration: 400,
    });
    listItems.current.get(selectedLocation.id)?.scrollIntoView({
      block: 'nearest',
      behavior: 'smooth',
    });
  }, [locationId, selectedLocation]);

  const clearFilters = () => {
    setParams(new URLSearchParams(), { replace: true });
    citySelectRef.current?.focus();
  };
  const removeFilter = (
    key: 'city' | 'vendor' | 'category',
    focusRef: RefObject<HTMLButtonElement | null>,
  ) => {
    setParam(key);
    focusRef.current?.focus();
  };
  const hasFilters = Boolean(city || vendor || category || locationId);

  return (
    <section className="flex min-h-[calc(100dvh-8.5rem)] flex-col md:h-[calc(100dvh-8rem)] md:min-h-0">
      <PageHeader
        title={title}
        subtitle={subtitle}
        subtitleLive
        back
        backLabel={t('common.back')}
      />
      <div className="mb-4 rounded-2xl border border-ink-200 bg-white p-1.5 shadow-sm">
        <div className="grid grid-cols-1 gap-1 sm:grid-cols-3 sm:gap-0 sm:divide-x sm:divide-ink-100">
          <FilterSelect
            icon={MapPin}
            active={Boolean(city)}
            ref={citySelectRef}
            label={t('map.filters.location')}
            value={city ?? ''}
            onChange={(value) => setParam('city', value || undefined)}
            options={[
              { value: '', label: t('map.filters.allTurkey') },
              ...cityOptions.map((option) => ({
                value: option.name,
                label: `${option.name} (${option.count})`,
              })),
            ]}
          />
          <FilterSelect
            icon={Store}
            active={Boolean(vendor)}
            ref={vendorSelectRef}
            label={t('map.filters.vendor')}
            value={vendor ?? ''}
            onChange={(value) => setParam('vendor', value || undefined)}
            options={[
              { value: '', label: t('map.filters.allVendors') },
              ...vendorOptions.map((option) => ({
                value: option.slug,
                label: `${option.name} (${option.count})`,
              })),
            ]}
          />
          <FilterSelect
            icon={LayoutGrid}
            active={Boolean(category)}
            ref={categorySelectRef}
            label={t('map.filters.category')}
            hint={t('map.filters.categoryHint')}
            value={category ?? ''}
            onChange={(value) => setParam('category', value || undefined)}
            options={[
              { value: '', label: t('map.filters.allCategories') },
              ...categoryOptions.map((option) => ({ value: option.slug, label: option.name })),
            ]}
          />
        </div>
      </div>

      {hasFilters && (
        <div
          role="group"
          className="my-3 flex flex-wrap items-center gap-2"
          aria-label={t('map.filters.active')}
        >
          {city && (
            <Chip
              active
              className="cursor-pointer"
              onClick={() => removeFilter('city', citySelectRef)}
              aria-label={t('map.filters.remove', { filter: city })}
            >
              {city} <X className="ml-1.5 size-3.5" aria-hidden />
            </Chip>
          )}
          {selectedVendor && (
            <Chip
              active
              className="cursor-pointer"
              onClick={() => removeFilter('vendor', vendorSelectRef)}
              aria-label={t('map.filters.remove', { filter: selectedVendor.name })}
            >
              {selectedVendor.name} <X className="ml-1.5 size-3.5" aria-hidden />
            </Chip>
          )}
          {selectedCategory && (
            <Chip
              active
              className="cursor-pointer"
              onClick={() => removeFilter('category', categorySelectRef)}
              aria-label={t('map.filters.remove', { filter: selectedCategory.name })}
            >
              {selectedCategory.name} <X className="ml-1.5 size-3.5" aria-hidden />
            </Chip>
          )}
          {locationId && (
            <Chip
              active
              className="cursor-pointer"
              onClick={() => {
                setParam('location');
                citySelectRef.current?.focus();
              }}
              aria-label={t('map.filters.removeStore')}
            >
              {t('map.filters.onlyStore')} <X className="ml-1.5 size-3.5" aria-hidden />
            </Chip>
          )}
          <button
            type="button"
            onClick={clearFilters}
            className="h-9 cursor-pointer rounded-lg px-2 text-sm font-semibold text-emerald-700 hover:bg-emerald-50"
          >
            {t('map.filters.clear')}
          </button>
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col gap-3 md:grid md:grid-cols-[minmax(0,360px)_minmax(0,1fr)]">
        <div className="relative h-[42dvh] min-h-[280px] overflow-hidden rounded-2xl bg-ink-100 md:order-2 md:h-auto md:min-h-0">
          {mapFailed ? (
            <div
              role="status"
              className="flex size-full items-center justify-center p-6 text-center text-sm text-ink-500"
            >
              <span>
                <MapPin className="mx-auto mb-2 size-6" aria-hidden />
                {t('map.unavailable')}
              </span>
            </div>
          ) : (
            <div className="absolute inset-0">
              <div ref={containerRef} className="size-full" data-testid="store-map" />
            </div>
          )}
        </div>

        <div className="order-2 md:order-1 md:min-h-0 md:overflow-y-auto md:pr-1">
          {loading ? (
            <p className="rounded-xl border border-ink-200 bg-ink-50 p-4 text-sm text-ink-500">
              {t('common.loading')}
            </p>
          ) : orderedLocations.length === 0 ? (
            <div className="rounded-xl border border-ink-200 bg-ink-50 p-5 text-center">
              <p className="text-sm text-ink-700">{t('map.noResults')}</p>
              <button
                type="button"
                onClick={clearFilters}
                className="mt-3 cursor-pointer text-sm font-semibold text-emerald-700 hover:underline"
              >
                {t('map.filters.clear')}
              </button>
            </div>
          ) : (
            <ul className="space-y-2" aria-label={t('map.results')}>
              {orderedLocations.map((location) => {
                const selected = location.id === locationId;
                return (
                  <li
                    key={location.id}
                    ref={(element) => {
                      if (element) listItems.current.set(location.id, element);
                      else listItems.current.delete(location.id);
                    }}
                    className={`scroll-m-2 rounded-xl border transition-colors ${selected ? 'border-ink-300 bg-white shadow-sm' : 'border-ink-200 bg-ink-50 hover:border-ink-300 hover:bg-white'}`}
                  >
                    <button
                      type="button"
                      aria-current={selected ? 'location' : undefined}
                      onClick={() => selectLocation(location.id)}
                      className="group flex w-full cursor-pointer items-start gap-3 rounded-t-xl p-4 pb-2 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink-500"
                    >
                      <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-emerald-100 font-semibold text-emerald-700">
                        {location.vendor.companyName.slice(0, 1)}
                      </span>
                      <span className="min-w-0">
                        <span className="block font-semibold text-ink-950 transition-colors group-hover:text-emerald-700">
                          {location.vendor.companyName} — {location.name}
                        </span>
                        <span className="mt-1 block text-sm text-ink-600">
                          {location.address}, {location.district ? `${location.district}, ` : ''}
                          {location.city}
                        </span>
                        <span className="mt-1 block text-xs text-ink-500">
                          {t('map.vendorProducts', { count: location.vendor.productCount })}
                        </span>
                      </span>
                    </button>
                    <div className="flex flex-wrap gap-4 px-4 pb-4 pl-[4.25rem] text-sm font-semibold">
                      <a
                        href={`https://www.google.com/maps/dir/?api=1&destination=${location.latitude},${location.longitude}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={t('map.directionsTo', { store: location.name })}
                        className="inline-flex items-center gap-1.5 text-emerald-700 hover:underline"
                      >
                        <Navigation className="size-4" aria-hidden /> {t('map.directions')}
                      </a>
                      <Link
                        to={`/v/${location.vendor.slug}`}
                        aria-label={t('map.storePageFor', { vendor: location.vendor.companyName })}
                        className="inline-flex items-center gap-1.5 text-ink-700 hover:underline"
                      >
                        <Store className="size-4" aria-hidden /> {t('map.storePage')}
                      </Link>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}

/** Select-only combobox: DOM focus stays on the segment while the listbox's active option moves. */
const FilterSelect = forwardRef<
  HTMLButtonElement,
  {
    icon: LucideIcon;
    label: string;
    hint?: string;
    active: boolean;
    value: string;
    options: { value: string; label: string }[];
    onChange: (value: string) => void;
  }
>(function FilterSelect({ icon: Icon, label, hint, active, value, options, onChange }, ref) {
  const id = useId();
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const search = useRef({ text: '', at: 0 });
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const selectedIndex = Math.max(
    0,
    options.findIndex((option) => option.value === value),
  );
  const currentIndex = Math.min(activeIndex, options.length - 1);
  const optionId = (index: number) => `${id}-option-${index}`;
  const openList = () => {
    setActiveIndex(selectedIndex);
    search.current = { text: '', at: 0 };
    setOpen(true);
  };
  const select = (index: number) => {
    const option = options[index];
    if (!option) return;
    onChange(option.value);
    setOpen(false);
    trigger.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !container.current?.contains(event.target))
        setOpen(false);
      // Do not cancel the event: another segment must receive this same pointer's click.
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  useEffect(() => {
    if (open)
      document.getElementById(`${id}-option-${currentIndex}`)?.scrollIntoView({ block: 'nearest' });
  }, [open, currentIndex, id]);

  return (
    <div
      ref={container}
      className={cn(
        'relative h-16 rounded-xl transition-colors focus-within:bg-ink-50 hover:bg-ink-50',
        open && 'z-20',
      )}
    >
      <button
        ref={(element) => {
          trigger.current = element;
          if (typeof ref === 'function') ref(element);
          else if (ref) ref.current = element;
        }}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={`${id}-listbox`}
        aria-labelledby={`${id}-caption`}
        aria-describedby={hint ? `${id}-hint` : undefined}
        aria-activedescendant={open && options[currentIndex] ? optionId(currentIndex) : undefined}
        className="absolute inset-0 size-full cursor-pointer truncate rounded-xl bg-transparent pt-6 pb-2 pl-12 pr-10 text-left text-[15px] font-medium text-ink-950 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
        onClick={() => {
          if (open) setOpen(false);
          else openList();
        }}
        onBlur={() => setOpen(false)}
        onKeyDown={(event) => {
          const key = event.key;
          if (key === 'Tab') {
            setOpen(false);
            return;
          }
          if (key === 'Escape') {
            if (open) {
              event.preventDefault();
              setOpen(false);
            }
            return;
          }
          if (['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', ' '].includes(key)) {
            event.preventDefault();
            if (!open) {
              openList();
              if (key === 'Home') setActiveIndex(0);
              if (key === 'End') setActiveIndex(options.length - 1);
            } else if (key === 'Enter' || key === ' ') select(currentIndex);
            else if (key === 'Home') setActiveIndex(0);
            else if (key === 'End') setActiveIndex(options.length - 1);
            else
              setActiveIndex(
                Math.max(
                  0,
                  Math.min(options.length - 1, currentIndex + (key === 'ArrowDown' ? 1 : -1)),
                ),
              );
            return;
          }
          if (key.length === 1 && !event.ctrlKey && !event.altKey && !event.metaKey) {
            event.preventDefault();
            const now = Date.now();
            const text = (now - search.current.at > 700 ? '' : search.current.text) + foldCity(key);
            search.current = { text, at: now };
            const query = [...text].every((letter) => letter === text[0]) ? text[0]! : text;
            const start = open ? currentIndex : selectedIndex;
            for (let offset = 1; offset <= options.length; offset += 1) {
              const index = (start + offset) % options.length;
              if (foldCity(options[index]!.label).startsWith(query)) {
                setActiveIndex(index);
                setOpen(true);
                break;
              }
            }
          }
        }}
      >
        {options[selectedIndex]?.label ?? ''}
      </button>
      <Icon
        className={cn(
          'pointer-events-none absolute left-4 top-1/2 size-5 -translate-y-1/2',
          active ? 'text-emerald-600' : 'text-ink-400',
        )}
        aria-hidden
      />
      <span
        id={`${id}-caption`}
        className="pointer-events-none absolute left-12 top-2.5 text-xs font-semibold text-ink-500"
      >
        {label}
      </span>
      <ChevronDown
        className="pointer-events-none absolute right-4 top-1/2 size-4 -translate-y-1/2 text-ink-400"
        aria-hidden
      />
      {hint && (
        <p id={`${id}-hint`} className="sr-only">
          {hint}
        </p>
      )}
      {open && (
        <ul
          id={`${id}-listbox`}
          role="listbox"
          aria-labelledby={`${id}-caption`}
          className="absolute left-0 top-full z-50 mt-1 max-h-80 w-full overflow-auto rounded-xl border border-ink-200 bg-white py-1 shadow-lg"
        >
          {options.map((option, index) => (
            <li
              key={option.value}
              id={optionId(index)}
              role="option"
              aria-selected={option.value === value}
              className={cn(
                'flex cursor-pointer items-center justify-between gap-2 px-4 py-3 text-sm text-ink-950 hover:bg-ink-50',
                currentIndex === index && 'bg-ink-50',
              )}
              onPointerMove={() => setActiveIndex(index)}
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => select(index)}
            >
              <span>{option.label}</span>
              {option.value === value && (
                <Check className="size-4 shrink-0 text-emerald-600" aria-hidden />
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
});
