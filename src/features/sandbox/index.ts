// Sandbox feature: offers chat models run_javascript (defined by the files feature, whose working folder, skills and
// other files it runs with) and the settings of the sandbox. Importing this module registers them with the core.
// (Showing HTML / SVG and running code blocks are in the core: components/SandboxFrame, components/CodeRun.)
import { registerSettingsTab } from '../../components/extensions';
import { lazyComponent } from '../../components/lazy';
import { SettingsPanelPlaceholder } from '../../components/placeholders';
import { registerToolProvider } from '../../state/tool-registry';
import { javascriptTool } from '../files';
import { sandboxSettings } from './state';
import { t } from './messages';

registerToolProvider({
  id: 'sandbox',
  label: () => t('tabLabel'),
  tools: (ctx) => [javascriptTool(ctx, { network: sandboxSettings.value.value.codeNetwork })]
});
// Its own tab: the sandbox serves both chat (code blocks, the tool) and files (HTML / SVG previews)
registerSettingsTab({ id: 'sandbox', label: () => t('tabLabel'), icon: 'code', Component: lazyComponent(() => import('./Settings').then((m) => m.SandboxSettings), { placeholder: SettingsPanelPlaceholder }) });
