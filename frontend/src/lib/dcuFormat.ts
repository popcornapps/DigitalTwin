// Display-only ID shortening shared across every DCU page - drops the unit
// prefix ('DCU-1-'/'DCU-2-') from entity/drum/cycle ids for readability
// (e.g. 'DCU-1-DRUM-A-CYC-0001' -> 'DRUM-A-CYC-0001'). The underlying ids
// (used for API calls, keys, search/filter logic, React `key` props) are
// NEVER touched - this only formats what gets rendered on screen.
export const stripUnitPrefix = (id: string): string => id.replace(/^DCU-\d+-/, '');
