// The editor's extensions, in the order their tools, panels and commands are listed. A feature (a mode, a tool, a
// panel, a timeline track) is one more extension here.
import type { Extension } from '../core/editor';
import { animation } from './animation';
import { layout } from './layout';
import { together } from './together';

export const EXTENSIONS: readonly Extension[] = [layout, animation, together];
