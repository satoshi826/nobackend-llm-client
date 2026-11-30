// Sandbox feature: the run_javascript tool for chat models. Importing this module registers it with the core.
// (Showing HTML / SVG and running code blocks are in the core: components/SandboxFrame, components/CodeRun.)
import { registerSettingsTab, registerToolView } from '../../components/extensions';
import { lazyComponent } from '../../components/lazy';
import { registerToolProvider } from '../../state/tool-registry';
import { RunOutput } from './RunOutput';
import { conversationFile } from '../files';
import { makeRunJavaScriptTool, RUN_JAVASCRIPT } from './tool';
import { t } from './messages';

registerToolProvider({
  id: 'sandbox',
  label: () => t('tabLabel'),
  // The code reads files as text: one that is not text is not found for it. By path as file tools read them, whose
  // refusals say what to name instead
  tools: ({ conv, history }) => [
    makeRunJavaScriptTool(async (path) => {
      const f = await conversationFile(conv, history, path);
      return typeof f.data === 'string' ? { text: f.data } : undefined;
    })
  ]
});
// Its own tab: the sandbox serves both chat (code blocks, the tool) and files (HTML / SVG previews)
registerSettingsTab({ id: 'sandbox', label: () => t('tabLabel'), icon: 'code', Component: lazyComponent(() => import('./Settings').then((m) => m.SandboxSettings)) });

registerToolView({
  names: [RUN_JAVASCRIPT],
  label: () => t('tool.label'),
  icon: 'code',
  editableField: { key: 'code', label: () => t('tool.codeField') },
  approvalNote: () => t('tool.approvalNote'),
  doneStatus: (p) => ((p.uiDetails as { failed?: boolean } | undefined)?.failed ? t('tool.failed') : undefined),
  Detail: RunOutput
});
