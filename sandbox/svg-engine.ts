// The module behind rsvg-convert, bundled into one file (scripts/carried.ts): the shell's worker runs its command, the
// sandbox page its drawing
export { rsvgConvert } from './svg-command';
export { serveSvg } from './svg-page';
