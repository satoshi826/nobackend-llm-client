// Sandbox feature: the settings of the sandbox. Importing this module registers them with the core.
// (Showing HTML / SVG and running code blocks are in the core: components/SandboxFrame, components/CodeRun; the shell's
// python3 and node, which follow these settings, in the files feature.)
import { registerSettingsTab } from '../../components/extensions';
import { lazyComponent } from '../../components/lazy';
import { SettingsPanelPlaceholder } from '../../components/placeholders';
import { t } from './messages';

// Its own tab: the sandbox serves both chat (code blocks, the shell's code) and files (HTML / SVG previews)
registerSettingsTab({ id: 'sandbox', label: () => t('tabLabel'), icon: 'code', Component: lazyComponent(() => import('./Settings').then((m) => m.SandboxSettings), { placeholder: SettingsPanelPlaceholder }) });
