import { BIOME_NAMES } from '../core/gen/biome';
import { ROCK_INFO, type RockType } from '../core/gen/geology';
import { Soil, SOIL_INFO, soilFertility } from '../core/gen/soil';
import { DRY, OCEAN, type HexMap } from '../core/map';
import { snowDepthM, WEEKS_PER_YEAR, weekLabel, type SeasonSim } from '../core/season';
import type { FineTerrain } from '../core/gen/fineTerrain';
import { peltLabel, peltQuality, RESOURCE_GROUPS, RESOURCES, richnessLabel, type Resources } from '../core/resources';
import { abundanceLabel, SPECIES, SPECIES_GROUPS, type Wildlife } from '../core/wildlife';
import { FARM_REACH_KM, HAY_PER_COW_T, siteLabel, type LandValues } from '../core/people/land';
import { type Farm, type FarmingState, Farms } from '../core/people/farms';
import { GOODS } from '../core/people/goods';
import { ADULT_AGE, describe, SMALL_CHILD_AGE, TASK_NAMES, type Task } from '../core/people/person';
import type { EventKind, Settling } from '../core/people/settling';
import { trailName } from '../core/people/trails';
import { type Place, rankOf, RANKS, Trade, type TradeState } from '../core/people/trade';
import { CRAFTS } from '../core/people/crafts';
import { OUTPOSTS } from '../core/people/outposts';
import { FOOD_SOURCE_NAMES, type FoodSource } from '../core/people/wildFood';
import { BRIDGE_FLOW, BRIDGED_LEVEL, type Reach, ROAD_NAMES, type Travel, TRAVEL_MODE_BY_ID, type TravelMode } from '../core/people/travel';
import { REACH_BANDS } from '../render/palette';
import { cap, fmtC, fmtDepth, fmtFlow, fmtHours, fmtIce, fmtM, fmtMm, fmtPct, plural } from './format';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export type InfoId = 'terrain' | 'water' | 'climate' | 'wildlife' | 'resources' | 'land' | 'travel' | 'people';

/** The info boxes, in order; keys 1–8 toggle them. */
export const INFO_BOXES: readonly { id: InfoId; title: string }[] = [
  { id: 'terrain', title: 'Terrain' },
  { id: 'water', title: 'Water' },
  { id: 'climate', title: 'Climate' },
  { id: 'wildlife', title: 'Wildlife' },
  { id: 'resources', title: 'Resources' },
  { id: 'land', title: 'Land use' },
  { id: 'travel', title: 'Travel' },
  { id: 'people', title: 'People' },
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
  travel: TravelContext | null;
  people: Settling | null;
  /** The fine heightmap, once built. */
  fine: FineTerrain | null;
}

export interface TravelContext {
  travel: Travel;
  mode: TravelMode;
  /** Whether the map shows travel, so tapping sets a start and a goal. */
  choosing: boolean;
  /** How far one gets from the start, once chosen. */
  reach: Reach | null;
}

/** A box line: a label and value, a subheading, a line of text, a colour scale, short texts side by side, or something that happened. */
type Row = [string, string] | { heading: string } | { text: string; muted?: boolean } | { legend: readonly { label: string; color: number }[] } | { cells: string[] } | { event: string; when: string; kind: EventKind };

const STORAGE_KEY = 'strategy.info';

/**
 * Toggle buttons (top right) that open a small box about the hovered or
 * selected tile, one topic at a time. Which box is open is remembered.
 */
export class TileInfo {
  private readonly boxes = $<HTMLDivElement>('info-boxes');
  private readonly buttons = new Map<InfoId, HTMLButtonElement>();
  private open: InfoId | null;
  private ctx: TileContext = { map: null, tile: -1, riverMinFlow: Infinity, season: null, wildlife: null, resources: null, land: null, travel: null, people: null, fine: null };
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

  /** Opens this box, unless it is open already. */
  openBox(id: InfoId): void {
    if (this.open !== id) this.toggle(id);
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
      // The people are the same wherever one points; only the last part is about the tile.
      if (map && id === 'people') rows = peopleRows(tile, this.ctx.people, this.touch);
      else if (!map || tile < 0) rows = [{ text: this.touch ? 'Tap a tile.' : 'Point at a tile.', muted: true }];
      else rows = this.rows(id, map, tile);
      boxes.push(box(id, title, rows));
    }
    this.boxes.replaceChildren(...boxes);
  }

  private rows(id: InfoId, map: HexMap, i: number): Row[] {
    switch (id) {
      case 'terrain':
        return terrainRows(map, i, this.ctx.people?.state.farming ?? null, this.ctx.land);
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
      case 'travel':
        return travelRows(map, i, this.ctx.travel, this.ctx.season, this.touch);
      case 'people':
        return peopleRows(i, this.ctx.people, this.touch);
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
    } else if ('legend' in row) {
      const div = document.createElement('div');
      div.className = 'legend';
      for (const { label, color } of row.legend) {
        const item = document.createElement('span');
        item.style.borderTopColor = `#${color.toString(16).padStart(6, '0')}`;
        item.textContent = label;
        div.append(item);
      }
      dl.append(div);
    } else if ('cells' in row) {
      const div = document.createElement('div');
      div.className = 'cells';
      for (const text of row.cells) {
        const item = document.createElement('span');
        item.textContent = text;
        div.append(item);
      }
      dl.append(div);
    } else if ('event' in row) {
      const div = document.createElement('div');
      div.className = `event ${row.kind}`;
      const when = document.createElement('span');
      when.className = 'when';
      when.textContent = row.when;
      div.append(when, ` ${row.event}`);
      dl.append(div);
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

/** Trees still standing (share of the ground): meadows are cleared from the forest, fields from forest and open ground alike. */
function treesLeft(trees: number, { cleared, ploughed }: FarmingState, i: number, tileHa: number): number {
  const fields = Math.min(ploughed[i]!, cleared[i]!);
  return Math.max(0, trees - (fields * trees + cleared[i]! - fields) / tileHa);
}

function terrainRows(map: HexMap, i: number, farming: FarmingState | null, land: LandValues | null): Row[] {
  const wb = map.waterBody[i]!;
  const kind = wb === DRY ? 'Land' : wb === OCEAN ? 'Sea' : `Lake #${wb - 1}`;
  const rows: Row[] = [{ text: `${kind} · q ${map.q[i]}, r ${map.r[i]}` }];
  if (wb === DRY) {
    rows.push(['Altitude', fmtM(map.ground[i]!)]);
    const biome = BIOME_NAMES[map.biome[i] as 0];
    const tileHa = land ? 100 * land.tileKm2 : Infinity;
    rows.push(['Cover', farming && farming.cleared[i]! > tileHa / 2 ? `Farmland, once ${biome}` : cap(biome)]);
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
      const left = farming ? treesLeft(trees, farming, i, tileHa) : trees;
      rows.push(['Trees', `${fmtPct(left)} of the ground${fmtPct(left) === fmtPct(trees) ? '' : ` (${fmtPct(trees)} before the farms)`}`]);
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

/** The neighbours laid out as on the map (index into DIRECTIONS). */
const AROUND = [
  [
    { d: 2, name: 'NW' },
    { d: 1, name: 'NE' },
  ],
  [
    { d: 3, name: 'W' },
    { d: 0, name: 'E' },
  ],
  [
    { d: 4, name: 'SW' },
    { d: 5, name: 'SE' },
  ],
];

/** The way from the start, if one is chosen; the going here; and the time to each neighbouring tile. */
function travelRows(map: HexMap, i: number, ctx: TravelContext | null, season: SeasonSim | null, touch: boolean): Row[] {
  if (!ctx) return [];
  const { travel, mode, reach } = ctx;
  travel.setSeason(season);
  const rows: Row[] = [];
  const act = touch ? 'Tap' : 'Click';
  if (reach) {
    if (i !== reach.from) {
      const days = reach.days[i]!;
      if (days === Infinity) rows.push(['From the start', 'over a week, or no way']);
      else {
        const way = travel.route(reach, i);
        const hours = travel.hoursPerDay(mode);
        rows.push(['From the start', days < 1 ? `${fmtHours(days * hours)} of a ${Math.round(hours)} h day` : `${days.toFixed(1)} days`]);
        const walked = way.filter((s) => s.onFoot).length;
        const km = `${Math.round((way.length - 1) * travel.tileKm)} km`;
        rows.push(['Way', walked > 0 && walked < way.length ? `${km}, last ${Math.round(walked * travel.tileKm)} on foot` : km]);
      }
    }
    rows.push({ legend: REACH_BANDS });
    rows.push({ text: i === reach.from ? `${act} another tile to see the way there.` : `${act} the start to remove it.`, muted: true });
  } else if (ctx.choosing) rows.push({ text: `${act} a tile to start from it.`, muted: true });

  rows.push({ heading: 'Here' });
  const going = travel.going(i);
  if (map.isWater(i)) rows.push(travel.iceShare(i) < 0.05 ? { text: 'Open water.' } : ['Ice', going > 0 ? 'bears people' : 'not safe to walk on']);
  if (going > 0) rows.push(['Walking', `${fmtPct(going)} of path speed`]);
  let road = 0;
  for (let d = 0; d < 6; d++) road = Math.max(road, travel.road(i, d));
  if (road > 0) rows.push(['Road', cap(ROAD_NAMES[road]!)]);
  const snow = travel.snowM(i);
  if (snow >= 0.01 && (going > 0 || !map.isWater(i))) rows.push(['Snow', fmtDepth(snow)]);
  const ford = travel.fordHours(i);
  if (ford >= 0.05 && road >= BRIDGED_LEVEL) rows.push(['River', map.flow[i]! <= BRIDGE_FLOW ? 'bridge' : 'ferry']);
  else if (ford >= 0.05) rows.push([ford > 1 ? 'River, by raft' : ford > 0.25 ? 'River, hard to wade' : 'Stream to wade', fmtHours(ford)]);

  rows.push({ heading: `To the next tile, ${TRAVEL_MODE_BY_ID[mode].name}` });
  for (const row of AROUND) {
    rows.push({
      cells: row.map(({ d, name }) => {
        const j = map.neighbors[i * 6 + d]!;
        const h = travel.hours(mode, i, d);
        if (j < 0 || h === Infinity) return `${name} –`;
        const rise = Math.round(map.surface(j) - map.surface(i));
        return `${name} ${fmtHours(h)}${Math.abs(rise) >= 10 ? ` ${rise > 0 ? '↑' : '↓'}${Math.abs(rise)} m` : ''}`;
      }),
    });
  }
  return rows;
}

/** The latest events shown. */
const EVENTS_SHOWN = 6;
const EVENTS_ON_PHONE = 2;

/** The settlers: how many, what they do, what they have, what happened lately; and who is in the tile. */
function peopleRows(i: number, settling: Settling | null, touch: boolean): Row[] {
  const s = settling?.state;
  if (!settling || !s || (!s.people.length && !s.dead.length)) {
    return [{ text: 'Nobody lives here yet.' }, { text: 'Press ▶ to let time pass: the first ship comes in May of year 1.', muted: true }];
  }
  const rows: Row[] = [];
  const { people, camp } = s;
  if (people.length) {
    const men = people.filter((p) => p.sex === 'm' && settling.age(p) >= ADULT_AGE).length;
    const women = people.filter((p) => p.sex === 'f' && settling.age(p) >= ADULT_AGE).length;
    const children = people.length - men - women;
    rows.push({ text: `${people.length.toLocaleString()} people: ${[plural(men, 'man', 'men'), plural(women, 'woman', 'women'), plural(children, 'child', 'children')].join(', ')}.` });
  }
  if (!people.length) rows.push({ text: `All ${s.dead.length} have died.` });
  if (camp && people.length) {
    const days = Math.round(settling.foodDays());
    const huts = Math.floor(camp.huts);
    rows.push({ cells: [`Food: ${days} days`, `Firewood: ${camp.wood.toFixed(1)} t`] });
    rows.push({ cells: [huts >= people.length ? 'Huts for all' : huts ? `Huts for ${huts}` : 'In tents', plural(camp.boats, 'rowing boat')] });
    const weak = settling.settlers.filter((p) => p.reserve < 0.6).length;
    if (weak) rows.push(['Weak from hunger', String(weak)]);

    const doing = new Map<Task, number>();
    for (const p of settling.settlers) if (settling.age(p) >= SMALL_CHILD_AGE && p.task !== 'child') doing.set(p.task, (doing.get(p.task) ?? 0) + 1);
    const tasks = [...doing].sort((a, b) => b[1] - a[1]).map(([t, n]) => `${n} ${TASK_NAMES[t]}`);
    const need = 7 * settling.dailyNeed();
    const caught = (Object.entries(camp.caught) as [FoodSource, number][]).filter(([, m]) => m > 0.02 * need).sort((a, b) => b[1] - a[1]);
    const got = Math.round((7 * caught.reduce((a, [, m]) => a + m, 0)) / need);
    const food = got ? ` Got food for ${plural(got, 'day')}: ${caught.map(([k]) => FOOD_SOURCE_NAMES[k]).join(', ')}.` : '';
    rows.push({ heading: 'This week' }, { text: `${cap(tasks.join(', '))}.${food}` });
  }

  if (s.farming && people.length) rows.push(...farmingRows(s.farming, settling, i));
  const here = i >= 0 ? settling.settlers.filter((p) => p.tile === i) : [];
  if (here.length && camp) {
    rows.push({ heading: i === camp.tile ? 'In the camp' : 'Here' });
    const who = here.map((p) => describe(p, settling.now));
    rows.push({ text: i === camp.tile ? who.join(', ') : here.map((p, k) => `${who[k]}, ${TASK_NAMES[p.task]}`).join('; ') });
  } else if (i >= 0 && !s.known[i]) rows.push({ text: 'Nobody has seen this place yet.', muted: true });

  rows.push({ heading: `What happened${s.dead.length ? ` (${plural(s.dead.length, 'death')} in the camp)` : ''}` });
  for (const e of s.log.slice(touch ? -EVENTS_ON_PHONE : -EVENTS_SHOWN).reverse()) {
    const month = weekLabel(e.week % WEEKS_PER_YEAR).split(' ')[1]!.slice(0, 3);
    rows.push({ event: e.text, when: `${month}, year ${Math.floor(e.week / WEEKS_PER_YEAR)}:`, kind: e.kind });
  }
  return rows;
}

/** The farms on the island, and those in the tile. */
function farmingRows(farming: FarmingState, settling: Settling, i: number): Row[] {
  const { farms, years, trade } = farming;
  let herd = 0;
  let hungry = 0;
  for (const f of farms) {
    if (f.craft >= 0) continue;
    herd += f.herd;
    if (f.hunger > 0.05) hungry++;
  }
  const rows: Row[] = [{ cells: [plural(farms.filter((f) => f.craft < 0).length, 'farm'), `${plural(Math.round(herd), 'cow')}`] }];
  const towns = trade.places.filter((p) => p.rank > 0 && rankOf(p) > 0);
  const crafts = years.at(-1)?.town ?? 0;
  if (crafts) rows.push({ text: `${crafts.toLocaleString()} live by crafts and trade${towns.length ? `, in ${listed(RANKS.map((r, k) => [r.name, towns.filter((p) => rankOf(p) === k).length] as const).slice(1).reverse())}` : ''}.` });
  const last = years.at(-1);
  if (last) rows.push({ text: `Last year: ${last.born} born, ${last.died} died${last.came ? `, ${last.came} came by ship` : ''}.` });
  if (hungry) rows.push({ text: `${plural(hungry, 'farm')} short of food this winter.` });
  const [, packTrails, cartTracks] = trade.km;
  if (trade.places.length > 1) rows.push({ text: `${trade.places.length} meeting places, ${Math.round(packTrails + cartTracks).toLocaleString()} km of roads.` });
  const seasonal = OUTPOSTS.map((o, kind) => [o.name, trade.outposts.filter((x) => x.kind === kind && x.farms > 0).length] as const);
  if (seasonal.some(([, n]) => n > 0)) rows.push({ text: `${cap(listed(seasonal))}.` });
  if (settling.weekOfYear !== null) rows.push({ text: `Now: ${Farms.season(settling.weekOfYear)}.`, muted: true });
  if (i < 0) return rows;

  const water = settling.waters.find((w) => w.tiles.includes(i));
  if (water) rows.push({ heading: `${water.name}, ${water.kind}, ${Math.round(water.km)} km long` });
  const here = farms.filter((f) => f.tile === i && f.craft < 0);
  if (here.length) rows.push({ heading: here.length > 1 ? `${here.length} farms here` : 'Farm here' });
  for (const f of here) rows.push({ text: farmText(f, settling) });
  for (const e of farming.empty) if (e.tile === i) rows.push({ heading: 'Empty farm' }, { text: `Founded in year ${e.founded}, left in year ${e.left}. The house still stands.` });
  for (const f of farms) if (f.tile === i && f.craft >= 0 && CRAFTS[f.craft]!.away) rows.push({ heading: `A ${CRAFTS[f.craft]!.name}'s hut` });
  for (const o of trade.outposts) {
    if (o.tile !== i || !o.farms) continue;
    const what = OUTPOSTS[o.kind]!;
    rows.push({ heading: cap(what.name) }, { text: `${what.id === 'summer' ? 'The animals of' : 'In late winter, people fish here from'} ${plural(o.farms, 'farm')}${what.id === 'summer' ? ' graze here in summer' : ''}. Since year ${o.founded}.` });
  }
  const { cleared, ploughed } = farming;
  if (cleared[i]! > 0.5) rows.push({ text: `Cleared here: ${Math.round(ploughed[i]!)} ha of fields, ${Math.round(cleared[i]! - ploughed[i]!)} ha of meadow.`, muted: true });
  const busy = trade.busy[i]!;
  if (busy >= 1) rows.push({ text: `Busiest way here: a ${trailName(busy)}, some ${plural(Math.round(busy), 'journey')} a year.`, muted: true });
  const place = Trade.placeAt(trade, i);
  if (place) rows.push(...placeRows(place, trade, i));
  return rows;
}

/** The district a tile belongs to: what it has, what it sells, and what it must get from elsewhere. */
function placeRows(p: Place, trade: TradeState, i: number): Row[] {
  const rows: Row[] = [];
  if (i === p.tile) {
    rows.push({ heading: `${p.name}, ${RANKS[rankOf(p)]!.name}` });
    if (p.town) rows.push({ text: `${plural(p.town, 'person', 'people')} here live by crafts and trade: ${CRAFTS.map((c, k) => [p.crafts[k]!, c] as const).filter(([n, c]) => n > 0 && !c.away).sort((a, b) => b[0] - a[0]).map(([n, c]) => plural(n, c.name, c.plural)).join(', ')}.` });
    if (p.ships >= 0.5) {
      const taken = GOODS.map((g, k) => [g.name, p.abroad[k]!] as const).filter(([, kg]) => kg > 50).sort((a, b) => b[1] - a[1]).map(([name, kg]) => `${name} ${fmtKg(kg)}`);
      rows.push({ text: `Some ${plural(Math.round(p.ships), 'ship')} from abroad a year, with grain and fine wares${taken.length ? `. They take ${taken.join(', ')}` : ''}.` });
    }
  }
  rows.push({ heading: `The district of ${p.name}` });
  const trappers = p.crafts.reduce((n, k, c) => n + (CRAFTS[c]!.away ? k : 0), 0);
  rows.push({ text: `${plural(p.farms, 'farm')}; ${p.people.toLocaleString()} people in all${trappers ? `, among them ${plural(trappers, 'trapper')} in the woods` : ''}.` });
  const own: string[] = [];
  const sells: [string, number][] = [];
  const buys: [string, number][] = [];
  const lacks: string[] = [];
  GOODS.forEach((good, g) => {
    const need = p.need[g]!;
    const [bought, sold] = [p.bought[g]!, p.sold[g]!];
    if (sold > Math.max(5, 0.03 * need)) sells.push([`${good.name} ${fmtKg(sold)}`, sold * good.days]);
    if (need < 1) return;
    const from = trade.places.find((q) => q.id === p.from[g]);
    if (bought > 0.05 * need) buys.push([`${good.name} ${fmtKg(bought)}${from ? ` (${from.name})` : ''}`, bought * good.days]);
    else if (p.made[g]! >= 0.9 * need && good.id !== 'wares') own.push(good.name);
    if (Math.min(p.made[g]! - sold, need) + bought < 0.75 * need) lacks.push(good.name);
  });
  const list = (of: [string, number][]) => of.sort((a, b) => b[1] - a[1]).map(([t]) => t).join(', ');
  if (own.length) rows.push({ text: `Enough of its own: ${own.join(', ')}.` });
  if (sells.length) rows.push({ text: `Sells: ${list(sells)}.` });
  if (buys.length) rows.push({ text: `Buys: ${list(buys)}.` });
  if (lacks.length) rows.push({ text: `Has too little: ${lacks.join(', ')}.` });
  return rows;
}

/** "2 towns and 5 villages"; leaves out what there is none of. */
function listed(of: readonly (readonly [string, number])[]): string {
  return of.filter(([, n]) => n > 0).map(([name, n]) => plural(n, name)).join(' and ');
}

/** An amount of goods in a year. */
function fmtKg(kg: number): string {
  return kg >= 950 ? `${(kg / 1000).toFixed(kg < 9500 ? 1 : 0)} t` : `${kg < 20 ? Math.round(kg) : Math.round(kg / 10) * 10} kg`;
}

function farmText(f: Farm, settling: Settling): string {
  const people = settling.state.people.filter((p) => p.household === f.id);
  const head = people.find((p) => p.id === f.head);
  const sum = (k: 'field' | 'meadow') => f.plots.reduce((a, p) => a + p[k], 0);
  return `${head ? `Run by ${describe(head, settling.now)}` : 'Nobody in charge'}: ${people.length} people since year ${f.founded}, ${plural(Math.round(f.herd), 'cow')}, ${sum('field').toFixed(1)} ha of barley, ${Math.round(sum('meadow'))} ha of cleared meadow${f.hunger > 0.05 ? '; short of food' : ''}.`;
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
