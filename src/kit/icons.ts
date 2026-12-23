/** Icons of the kit: 24 px grid, 2 px line, like the ones in the side panel. */
const PATHS = {
  alert: '<path d="M12 3 2 20h20Zm0 7v4m0 3h.01"/>',
  bell: '<path d="M6 16V10a6 6 0 0 1 12 0v6l2 2H4ZM10 21h4"/>',
  bolt: '<path d="M13 2 4 14h7l-1 8 9-12h-7Z"/>',
  chart: '<path stroke-width="3" d="M4 19v-7m8 7V4m8 15V9"/>',
  check: '<path d="m5 13 4 4L19 7"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  download: '<path d="M12 3v13m-5-5 5 5 5-5M4 20h16"/>',
  ear: '<path d="M6 8.5a6.5 6.5 0 1 1 13 0c0 6-6 6-6 10a3.5 3.5 0 1 1-7 0"/><path d="M15 8.5a2.5 2.5 0 0 0-5 0v1a2 2 0 1 1 0 4"/>',
  eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/>',
  link: '<path d="m9 15 6-6m-5-2 3-3a5 5 0 0 1 7 7l-3 3m-3 3-3 3a5 5 0 0 1-7-7l3-3"/>',
  pin: '<path d="M12 17v5"/><path d="M9 10.8V4h6v6.8l3 3.2v3H6v-3z"/>',
  play: '<path d="M6 4v16l14-8Z"/>',
  question: '<path d="M8.5 8.5a3.5 3.5 0 1 1 5.6 2.8c-1.4 1-2.1 1.7-2.1 3.2M12 19h.01"/>',
  quote: '<path d="M4 5h16v11H11l-5 4v-4H4ZM8 9h8M8 12h5"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>',
  star: '<path d="m12 2 3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1Z"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
} as const;

export type IconName = keyof typeof PATHS;
export const ICONS = Object.keys(PATHS) as IconName[];
/** Unknown names give the info icon, so a mod with a typo still works. */
export const iconSvg = (name: string) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PATHS[name as IconName] ?? PATHS.info}</svg>`;
