import { DEFAULT_PARAMS, type MapParams } from '../src/core/params';

/**
 * The game's world (275 km across) on coarse 5 km tiles, so tests run fast. The
 * generator works in km, so this is the same world as the game's 1 km tiles in
 * less detail (about a tenth less land: fjords narrower than a tile take the whole tile).
 */
export const TEST_PARAMS: MapParams = { ...DEFAULT_PARAMS, tilesAcross: 55, tileSizeKm: 5 };

/** The game's world at full resolution (1 km tiles), for the slower checks that detail holds up. */
export const GAME_PARAMS: MapParams = DEFAULT_PARAMS;
