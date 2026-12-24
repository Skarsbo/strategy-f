import { BIOME_NAMES } from '../core/gen/biome';
import { ROCK_INFO, type RockType } from '../core/gen/geology';
import { Soil, SOIL_INFO, soilFertility } from '../core/gen/soil';
import { DRY, OCEAN, type HexMap } from '../core/map';
import { snowDepthM, weekLabel, type SeasonSim } from '../core/season';
import type { FineTerrain } from '../core/gen/fineTerrain';
import { peltLabel, peltQuality, RESOURCE_GROUPS, RESOURCES, richnessLabel, type Resources } from '../core/resources';
import { abundanceLabel, SPECIES, SPECIES_GROUPS, type Wildlife } from '../core/wildlife';
import { FARM_REACH_KM, HAY_PER_COW_T, siteLabel, type LandValues } from '../core/people/land';
import { cap, fmtC, fmtDepth, fmtFlow, fmtIce, fmtM, fmtMm, fmtPct } from './format';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export type InfoId = 'terrain' | 'water' | 'climate' | 'wildlife' | 'resources' | 'land';

/** The info boxes, in order; keys 1–6 toggle them. */
export const INFO_BOXES: readonly { id: InfoId; title: string }[] = [
  { id: 'terrain', title: 'Terrain' },
  { id: 'water', title: 'Water' },
  { id: 'climate', title: 'Climate' },
  { id: 'wildlife', title: 'Wildlife' },
  { id: 'resources', title: 'Resources' },
  { id: 'land', title: 'Land use' },
];

/** What the boxes describe: a tile of a map, with the season and wildlife if there are any. */
export interface TileContext {
  map: HexMap | null;
  tile: number;
  riverMinFlow: number;
  season: SeasonSim | null;
  wildlife: Wildlife | null;
  resources: Resources | null;
  land: LandValues | null;
  /** The fine heightmap, once built. */
  fine: FineTerrain | null;
}

/** A box line: a label and value, a subheading, or a line of text. */
type Row = [string, string] | { heading: string } | { text: string; muted?: boolean };

const STORAGE_KEY = 'strategy.info';

/**
 * Toggle buttons (top right) that open a small box about the hovered or
 * selected tile, one topic at a time. Which box is open is remembered.
 */
export class TileInfo {
  private readonly boxes = $<HTMLDivElement>('info-boxes');
  private readonly buttons = new Map<InfoId, HTMLButtonElement>();
  private open: InfoId | null;
  private ctx: TileContext = { map: null, tile: -1, riverMinFlow: Infinity, season: null, wildlife: null, resources: null, land: null, fine: null };
  private readonly touch = window.matchMedia('(pointer: coarse)').matches;

  constructor() {
    this.open = loadOpen();
    const bar = $<HTMLDivElement>('info-toggles');
    INFO_BOXES.forEach(({ id, title }, k) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.id = `info-${id}`;
      b.textContent = title;
      b.title = `${title} of the tile (${k + 1})`;
      b.addEventListener('click', () => {
        this.toggle(id);
        b.blur();
      });
      bar.append(b);
      this.buttons.set(id, b);
    });
    this.render();
  }

  /** Opens this box and closes the others, or closes it if it is already open. */
  toggle(id: InfoId): void {
    this.open = this.open === id ? null : id;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.open ? [this.open] : []));
    } catch {
      // Private browsing: just don't remember.
    }
    this.render();
  }

  show(ctx: TileContext): void {
    this.ctx = ctx;
    this.render();
  }

  private render(): void {
    for (const [id, b] of this.buttons) b.setAttribute('aria-pressed', String(this.open === id));
    const { map, tile } = this.ctx;
    const boxes: HTMLElement[] = [];
    for (const { id, title } of INFO_BOXES) {
      if (this.open !== id) continue;
      let rows: Row[];
      if (!map || tile < 0) rows = [{ text: this.touch ? 'Tap a tile.' : 'Point at a tile.', muted: true }];
      else rows = this.rows(id, map, tile);
      boxes.push(box(id, title, rows));
    }
    this.boxes.replaceChildren(...boxes);
  }

  private rows(id: InfoId, map: HexMap, i: number): Row[] {
    switch (id) {
      case 'terrain':
        return terrainRows(map, i);
      case 'water':
        return waterRows(map, i, this.ctx.riverMinFlow, this.ctx.season, this.ctx.fine);
      case 'climate':
        return climateRows(map, i, this.ctx.season);
      case 'wildlife':
        return wildlifeRows(i, this.ctx.wildlife, this.ctx.season);
      case 'resources':
        return resourceRows(map, i, this.ctx.resources, this.ctx.wildlife);
      case 'land':
        return landRows(map, i, this.ctx.land);
    }
  }
}

function loadOpen(): InfoId | null {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as unknown;
    if (Array.isArray(saved)) return saved.find((x): x is InfoId => INFO_BOXES.some((b) => b.id === x)) ?? null;
  } catch {
    // Unreadable: use the default.
  }
  return 'terrain';
}

function box(id: InfoId, title: string, rows: Row[]): HTMLElement {
  const section = document.createElement('section');
  section.className = 'hud info-box';
  section.dataset.info = id;
  const h = document.createElement('h2');
  h.textContent = title;
  const dl = document.createElement('dl');
  for (const row of rows) {
    if (Array.isArray(row)) {
      const dt = document.createElement('dt');
      dt.textContent = row[0];
      const dd = document.createElement('dd');
      dd.textContent = row[1];
      dl.append(dt, dd);
    } else {
      const div = document.createElement('div');
      if ('heading' in row) {
        div.className = 'sub';
        div.textContent = row.heading;
      } else {
        div.className = row.muted ? 'text muted' : 'text';
        div.textContent = row.text;
      }
      dl.append(div);
    }
  }
  section.append(h, dl);
  return section;
}

function terrainRows(map: HexMap, i: number): Row[] {
  const wb = map.waterBody[i]!;
  const kind = wb === DRY ? 'Land' : wb === OCEAN ? 'Sea' : `Lake #${wb - 1}`;
  const rows: Row[] = [{ text: `${kind} · q ${map.q[i]}, r ${map.r[i]}` }];
  if (wb === DRY) {
    rows.push(['Altitude', fmtM(map.ground[i]!)]);
    rows.push(['Cover', cap(BIOME_NAMES[map.biome[i] as 0])]);
    const trees = map.treeCover[i]!;
    if (trees >= 0.05) {
      const kinds = (
        [
          ['broadleaf', map.broadleaf[i]!],
          ['conifer', map.conifer[i]!],
          ['birch', map.birch[i]!],
        ] as const
      )
        .filter(([, share]) => share >= 0.1)
        .sort((a, b) => b[1] - a[1])
        .map(([name, share]) => `${name} ${fmtPct(share)}`);
      rows.push(['Trees', `${fmtPct(trees)} of the ground`]);
      rows.push(['Woods', kinds.join(', ')]);
    }
    const soil = map.soil[i]!;
    rows.push(['Soil', `${cap(SOIL_INFO[soil as 0].name)}, ${fmtDepth(map.soilDepth[i]!)}`]);
    if (map.parentRock[i] !== map.bedrock[i]) {
      const washed = soil === Soil.ALLUVIUM || soil === Soil.OUTWASH || soil === Soil.LAKE_CLAY || soil === Soil.MARINE_CLAY;
      rows.push(['Soil from', `${cap(rockName(map.parentRock[i]!))}, ${washed ? 'washed down' : 'carried by ice'}`]);
    }
    if (soil !== Soil.PEAT) rows.push(['Fertility', fertilityLabel(soilFertility(map, i))]);
  } else {
    rows.push([wb === OCEAN ? 'Seabed' : 'Lakebed', fmtM(map.ground[i]!)]);
    rows.push(['Depth', fmtM(map.depth(i))]);
  }
  const rock = ROCK_INFO[map.bedrock[i] as RockType];
  rows.push(['Bedrock', cap(rock.name)]);
  if (wb === DRY) rows.push({ text: rock.note, muted: true });
  const ice = map.iceFlux[i]!;
  const carved = map.glacialErosion[i]!;
  const moraine = map.moraine[i]!;
  const shore = map.marineLimit[i]!;
  if (ice > 0 || carved >= 1 || moraine >= 0.05 || shore >= 1) {
    rows.push({ heading: 'Ice age' });
    if (ice > 0) {
      rows.push(['Glacier', `${fmtM(map.iceThickness[i]!)} thick`]);
      rows.push(['Ice surface', fmtM(map.iceSurface[i]!)]);
      rows.push(['Ice flow', fmtIce(ice)]);
    }
    if (carved >= 1) rows.push(['Carved', `${fmtM(carved)} deeper`]);
    if (moraine >= 0.05) rows.push(['End moraine', `${fmtPct(moraine)} of the tile`]);
    if (shore >= 1) rows.push(['Old shoreline', fmtM(shore)]);
    if (wb === DRY && map.postglacialSea[i]) rows.push(['Then', `sea floor, ${fmtM(shore - map.ground[i]!)} deep`]);
  }
  return rows;
}

function rockName(r: number): string {
  return ROCK_INFO[r as RockType].name;
}

function fertilityLabel(f: number): string {
  return f < 0.12 ? 'barren' : f < 0.3 ? 'poor' : f < 0.5 ? 'fair' : f < 0.7 ? 'good' : 'rich';
}

function waterRows(map: HexMap, i: number, riverMinFlow: number, season: SeasonSim | null, fine: FineTerrain | null): Row[] {
  const wb = map.waterBody[i]!;
  const rows: Row[] = [];
  if (wb === DRY) {
    const g = map.ground[i]!;
    rows.push(['Water table', `${fmtM(g - map.water[i]!)} down`]);
  } else {
    rows.push(['Surface', fmtM(map.water[i]!)]);
  }
  if (wb !== OCEAN) {
    const f = map.flow[i]!;
    const kind = wb !== DRY ? 'Outflow' : f >= riverMinFlow ? 'River' : f >= 0.2 ? 'Stream' : 'Runoff';
    rows.push([kind, fmtFlow(f)]);
  }
  if (fine && wb === DRY) {
    const pond = fine.pondShare[i]!;
    const bog = fine.bogShare[i]!;
    if (pond >= 0.01) rows.push(['Ponds', `${Math.round(pond * 100)}% of the tile`]);
    if (bog >= 0.01) rows.push(['Bog', `${Math.round(bog * 100)}% of the tile`]);
  }
  if (map.waterfall[i]! > 0) rows.push(['Waterfall', `${fmtM(map.waterfall[i]!)} (hanging valley)`]);
  if (season && season.shownWeek >= 0) {
    const week: Row[] = [];
    if (wb !== OCEAN && map.flow[i]! >= 0.2) week.push(['Flow', fmtFlow(season.flow[i]!)]);
    if (wb !== DRY && wb !== OCEAN) week.push(['Ice', season.lakeIce[i]! > 0.5 ? 'frozen' : 'open']);
    if (wb === OCEAN) week.push(['Sea ice', season.seaIce[i]! > 0.5 ? 'frozen' : 'open']);
    if (week.length) rows.push({ heading: `This week (${weekLabel(season.shownWeek)})` }, ...week);
  }
  return rows;
}

function climateRows(map: HexMap, i: number, season: SeasonSim | null): Row[] {
  const wb = map.waterBody[i]!;
  const t = map.temperature[i]!;
  const swing = map.seasonality[i]!;
  const rows: Row[] = [
    ['Mean', fmtC(t)],
    ['Winter–summer', `${fmtC(t - swing)} to ${fmtC(t + swing)}`],
    ['Precipitation', fmtMm(map.precipitation[i]!)],
  ];
  if (wb === DRY) rows.push(['Summer sun', `${fmtPct(map.insolation[i]!)} of level ground`]);
  if (season && season.shownWeek >= 0) {
    rows.push({ heading: `This week (${weekLabel(season.shownWeek)})` });
    rows.push(['Temperature', fmtC(season.temperature[i]!)]);
    if (wb !== OCEAN) rows.push(['Precipitation', `${Math.round(season.precipitation[i]!)} mm`]);
    const snow = season.snow[i]!;
    if (wb === DRY) rows.push(['Snow', snow >= 1 ? fmtDepth(snowDepthM(snow)) : 'none']);
    if (wb === DRY) rows.push(['Sun', `${fmtPct(season.sunlight[i]!)} of level ground`]);
  }
  return rows;
}

function resourceRows(map: HexMap, i: number, resources: Resources | null, wildlife: Wildlife | null): Row[] {
  if (!resources) return [];
  const rows: Row[] = [];
  for (const [group, label] of Object.entries(RESOURCE_GROUPS)) {
    const found: Row[] = [];
    for (const r of RESOURCES) {
      if (r.group !== group) continue;
      const v = resources.richness[r.id][i]!;
      if (v >= 0.05) found.push([cap(r.name), richnessLabel(v)]);
    }
    if (found.length) rows.push({ heading: label }, ...found);
  }
  // Furs: the fur animals here, and how thick their winter coats grow.
  if (wildlife) {
    const furs = SPECIES.filter((s) => s.group === 'fur' && wildlife.relative(s.id, i) >= 0.2).map((s) => s.name);
    if (furs.length) {
      const winter = map.temperature[i]! - map.seasonality[i]!;
      rows.push({ heading: 'Furs' }, ['Pelts', peltLabel(peltQuality(winter))], { text: cap(furs.join(', ')), muted: true });
    }
  }
  if (!rows.length) rows.push({ text: 'Nothing of note.', muted: true });
  return rows;
}

/** What the tile gives people in a year. Amounts are for the whole tile. */
function landRows(map: HexMap, i: number, land: LandValues | null): Row[] {
  if (!land) return [];
  const rows: Row[] = [];
  const amount = (id: 'hay' | 'grazing' | 'wood' | 'hunting' | 'fishing') => land.value[id][i]! * land.tileKm2;
  if (!map.isWater(i)) {
    rows.push(['Farm site', siteLabel(land.value.farm[i]!)]);
    if (map.hasNeighbour(i, (j) => map.waterBody[j] === OCEAN)) {
      rows.push(['Landing place', siteLabel(land.value.landing[i]!)]);
      const s = land.shelter[i]!;
      rows.push(['Shelter', s >= 0.7 ? 'sheltered' : s >= 0.3 ? 'partly open' : 'open to the sea']);
    }
    const w = land.freshWater[i]!;
    rows.push(['Fresh water', w >= 0.7 ? 'plenty' : w >= 0.3 ? 'a small stream' : 'scarce']);

    rows.push({ heading: 'Farming' });
    const ha = 100 * land.tileKm2 * land.ploughable[i]!;
    const kg = land.grainKgHa[i]!;
    if (kg < 100) rows.push(['Barley', 'too cold']);
    else if (ha < 1) rows.push(['Barley', 'no ground to plough']);
    else rows.push(['Barley', `${Math.round(kg / 10) * 10} kg/ha`], ['Could be ploughed', `${Math.round(ha)} ha`]);
    rows.push(['Open today', fmtPct(land.open[i]!)]);
    const hay = amount('hay');
    rows.push(['Hay', hayLabel(hay)], [`Hay within ${FARM_REACH_KM} km`, hayLabel(land.hayNearT[i]!)]);
    const grazing = Math.round(amount('grazing'));
    rows.push(['Summer grazing', grazing < 1 ? 'none' : `${grazing} cattle`]);
    const wood = amount('wood');
    if (wood >= 5) rows.push(['Wood grows', `${Math.round(wood / 10) * 10} m³ a year`]);
  }
  const wild: Row[] = [];
  const hunting = feeds(amount('hunting'));
  const fishing = feeds(amount('fishing'));
  if (hunting) wild.push(['Hunting', hunting]);
  if (fishing) wild.push(['Fishing and shore', fishing]);
  if (wild.length) rows.push({ heading: 'Wild food, each year' }, ...wild);
  if (!rows.length) rows.push({ text: 'Nothing of use.', muted: true });
  return rows;
}

/** An amount of hay (t), and the cows it keeps over the winter. */
function hayLabel(t: number): string {
  if (t < 0.5) return 'none';
  const cows = Math.floor(t / HAY_PER_COW_T);
  return `${Math.round(t)} t${cows < 1 ? '' : cows === 1 ? ' (1 cow)' : ` (${cows} cows)`}`;
}

/** People fed by a tile, or how many such tiles it takes to feed one. */
function feeds(people: number): string | null {
  if (people < 0.005) return null;
  if (people >= 0.95) return people < 1.5 ? 'feeds 1 person' : `feeds ${Math.round(people)} people`;
  return `1 person per ${Math.round(1 / people)} tiles`;
}

function wildlifeRows(i: number, wildlife: Wildlife | null, season: SeasonSim | null): Row[] {
  if (!wildlife) return [];
  const week = season?.shownWeek ?? -1;
  const rows: Row[] = [];
  for (const [group, label] of Object.entries(SPECIES_GROUPS)) {
    const found: Row[] = [];
    for (const s of SPECIES) {
      if (s.group !== group) continue;
      const year = wildlife.relative(s.id, i);
      const now = wildlife.relative(s.id, i, week);
      const name = `${cap(s.name)}${s.dangerous ? ' (!)' : ''}`;
      if (now >= 0.05) found.push([name, abundanceLabel(now)]);
      else if (year >= 0.05 && s.migration) found.push([name, s.migration.absent]);
    }
    if (found.length) rows.push({ heading: label }, ...found);
  }
  if (!rows.length) rows.push({ text: 'Nothing worth hunting or fishing.', muted: true });
  return rows;
}
