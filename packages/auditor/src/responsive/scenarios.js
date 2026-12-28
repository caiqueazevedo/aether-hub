export const DEVICE_CLASSES = {
  mobile: 'Celular',
  tablet: 'Tablet',
  desktop: 'Desktop',
  tv: 'TV',
  zoom: 'Zoom'
};

export const ZOOM_KINDS = {
  browser: 'Zoom do navegador',
  os: 'Escala do sistema/monitor',
  device: 'Zoom de tela do aparelho',
  text: 'Tamanho de fonte do sistema'
};

const MOBILE = [
  { name: 'iPhone SE (1ª geração)', width: 320, height: 568, dpr: 2 },
  { name: 'Android compacto', width: 360, height: 800, dpr: 3 },
  { name: 'iPhone SE / 8', width: 375, height: 667, dpr: 2 },
  { name: 'iPhone 13/14', width: 390, height: 844, dpr: 3 },
  { name: 'Android grande', width: 412, height: 915, dpr: 2.625 },
  { name: 'iPhone Pro Max', width: 430, height: 932, dpr: 3 }
];

const TABLET = [
  { name: 'iPad', width: 768, height: 1024, dpr: 2 },
  { name: 'Android 10"', width: 800, height: 1280, dpr: 2 },
  { name: 'iPad 10ª geração', width: 820, height: 1180, dpr: 2 },
  { name: 'iPad Pro 12.9"', width: 1024, height: 1366, dpr: 2 }
];

const DESKTOP = [
  { name: 'Notebook HD', width: 1280, height: 720, dpr: 1 },
  { name: 'Notebook 1366', width: 1366, height: 768, dpr: 1 },
  { name: 'MacBook Air', width: 1440, height: 900, dpr: 2 },
  { name: 'Notebook 1536', width: 1536, height: 864, dpr: 1.25 },
  { name: 'Full HD', width: 1920, height: 1080, dpr: 1 },
  { name: 'QHD', width: 2560, height: 1440, dpr: 1 },
  { name: 'Monitor vertical Full HD', width: 1080, height: 1920, dpr: 1, orientation: 'portrait' },
  { name: 'Monitor vertical QHD', width: 1440, height: 2560, dpr: 1, orientation: 'portrait' }
];

const TV = [
  { name: 'TV HD', width: 1280, height: 720, dpr: 1 },
  { name: 'TV Full HD', width: 1920, height: 1080, dpr: 1 },
  { name: 'TV 4K (navegador da TV)', width: 1920, height: 1080, dpr: 2 },
  { name: 'TV 4K nativa', width: 3840, height: 2160, dpr: 1 },
  { name: 'Painel vertical Full HD', width: 1080, height: 1920, dpr: 1, orientation: 'portrait' },
  { name: 'Painel vertical 4K (navegador da TV)', width: 1080, height: 1920, dpr: 2, orientation: 'portrait' }
];

const ZOOM = [
  { kind: 'browser', base: 'desktop-1366x768-landscape', zoom: 1.25 },
  { kind: 'browser', base: 'desktop-1366x768-landscape', zoom: 1.5 },
  { kind: 'browser', base: 'desktop-1366x768-landscape', zoom: 2 },
  { kind: 'browser', base: 'desktop-1280x1024-landscape', zoom: 4 },
  { kind: 'browser', base: 'mobile-390x844-portrait', zoom: 1.5 },
  { kind: 'browser', base: 'mobile-390x844-portrait', zoom: 2 },
  { kind: 'browser', base: 'tablet-820x1180-portrait', zoom: 2 },
  { kind: 'os', base: 'desktop-1920x1080-landscape', zoom: 1.25 },
  { kind: 'os', base: 'desktop-1920x1080-landscape', zoom: 1.5 },
  { kind: 'os', base: 'desktop-1920x1080-landscape', zoom: 1.75 },
  { kind: 'os', base: 'desktop-1920x1080-landscape', zoom: 2 },
  { kind: 'os', base: 'desktop-1920x1080-landscape', zoom: 1.5, browserZoom: 1.5 },
  { kind: 'device', base: 'mobile-412x915-portrait', zoom: 1.15 },
  { kind: 'device', base: 'mobile-412x915-portrait', zoom: 1.3 },
  { kind: 'device', base: 'mobile-430x932-portrait', zoom: 430 / 375 },
  { kind: 'text', base: 'mobile-390x844-portrait', textScale: 1.3 },
  { kind: 'text', base: 'mobile-390x844-portrait', textScale: 2 },
  { kind: 'text', base: 'desktop-1366x768-landscape', textScale: 2 },
  { kind: 'text', base: 'tablet-1180x820-landscape', textScale: 1.5 }
];

const QUICK = new Set([
  'mobile-360x800-portrait',
  'mobile-390x844-portrait',
  'mobile-844x390-landscape',
  'tablet-820x1180-portrait',
  'tablet-1180x820-landscape',
  'desktop-1366x768-landscape',
  'desktop-1920x1080-landscape',
  'desktop-1080x1920-portrait',
  'tv-1920x1080@2-landscape',
  'zoom-browser-200-desktop-1366x768-landscape',
  'zoom-browser-400-desktop-1280x1024-landscape',
  'zoom-os-150-desktop-1920x1080-landscape',
  'zoom-device-130-mobile-412x915-portrait',
  'zoom-text-200-mobile-390x844-portrait'
]);

const isMobileClass = (deviceClass) => deviceClass === 'mobile' || deviceClass === 'tablet';

function deviceScenario(deviceClass, device, orientation) {
  const portrait = orientation === 'portrait';
  const long = Math.max(device.width, device.height);
  const short = Math.min(device.width, device.height);
  const width = portrait ? short : long;
  const height = portrait ? long : short;
  const dprTag = deviceClass === 'tv' && device.dpr !== 1 ? `@${device.dpr}` : '';
  return {
    id: `${deviceClass}-${width}x${height}${dprTag}-${orientation}`,
    label: `${device.name} · ${width}×${height} · ${portrait ? 'retrato' : 'paisagem'}`,
    deviceClass,
    orientation,
    viewport: { width, height },
    dpr: device.dpr,
    isMobile: isMobileClass(deviceClass),
    hasTouch: isMobileClass(deviceClass),
    zoom: null,
    baseId: null
  };
}

function expandDevices(deviceClass, list) {
  const scenarios = [];
  for (const device of list) {
    if (device.orientation) scenarios.push(deviceScenario(deviceClass, device, device.orientation));
    else if (deviceClass === 'desktop' || deviceClass === 'tv') scenarios.push(deviceScenario(deviceClass, device, 'landscape'));
    else scenarios.push(deviceScenario(deviceClass, device, 'portrait'), deviceScenario(deviceClass, device, 'landscape'));
  }
  return scenarios;
}

function zoomScenario(spec, base) {
  const factor = (spec.zoom ?? 1) * (spec.browserZoom ?? 1);
  const percent = Math.round((spec.zoom ?? spec.textScale) * 100);
  const extra = spec.browserZoom ? `+browser-${Math.round(spec.browserZoom * 100)}` : '';
  const width = Math.floor(base.viewport.width / factor);
  const height = Math.floor(base.viewport.height / factor);
  const what = spec.kind === 'text' ? `fonte ${percent}%` : `${percent}%${spec.browserZoom ? ` + navegador ${Math.round(spec.browserZoom * 100)}%` : ''}`;
  return {
    id: `zoom-${spec.kind}-${percent}${extra}-${base.id}`,
    label: `${ZOOM_KINDS[spec.kind]} ${what} · ${base.label.split(' · ')[0]} (${width}×${height} CSS)`,
    deviceClass: 'zoom',
    orientation: base.orientation,
    viewport: { width, height },
    dpr: Math.round(base.dpr * factor * 1000) / 1000,
    isMobile: base.isMobile,
    hasTouch: base.hasTouch,
    zoom: { kind: spec.kind, factor, textScale: spec.textScale ?? 1, baseClass: base.deviceClass },
    baseId: base.id
  };
}

const EXTRA_BASES = [{ deviceClass: 'desktop', device: { name: 'Monitor 5:4', width: 1280, height: 1024, dpr: 1 }, orientation: 'landscape' }];

export function allScenarios() {
  const devices = [
    ...expandDevices('mobile', MOBILE),
    ...expandDevices('tablet', TABLET),
    ...expandDevices('desktop', DESKTOP),
    ...expandDevices('tv', TV)
  ];
  const bases = new Map([...devices, ...EXTRA_BASES.map((item) => deviceScenario(item.deviceClass, item.device, item.orientation))].map((item) => [item.id, item]));
  const zooms = ZOOM.map((spec) => {
    const base = bases.get(spec.base);
    if (!base) throw new Error(`Cenário base desconhecido: ${spec.base}`);
    return zoomScenario(spec, base);
  });
  return { devices, zooms, bases };
}

export function buildScenarios({ preset = 'full', classes = null, only = null } = {}) {
  const { devices, zooms, bases } = allScenarios();
  let selected = [...devices, ...zooms];
  if (preset === 'quick') selected = selected.filter((item) => QUICK.has(item.id));
  if (classes?.length) selected = selected.filter((item) => classes.includes(item.deviceClass));
  if (only?.length) selected = selected.filter((item) => only.includes(item.id));
  const ids = new Set(selected.map((item) => item.id));
  for (const scenario of [...selected]) {
    if (scenario.baseId && !ids.has(scenario.baseId)) {
      const base = bases.get(scenario.baseId);
      selected.push({ ...base, supportOnly: true });
      ids.add(base.id);
    }
  }
  return selected;
}
