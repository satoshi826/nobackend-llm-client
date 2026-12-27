// The settings of Cycles and of baking as Blender 5.3 has them (render-rna.json, written by scripts/bpy-diff/render-rna.py)
import RNA from './render-rna.json';
import { settingsRna } from './settings';

export const RENDER_RNA = settingsRna(RNA);
