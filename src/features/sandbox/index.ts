// Sandbox feature: the run_javascript tool for chat models. Importing this module registers it with the core.
// (Showing HTML / SVG and running code blocks are in the core: components/SandboxFrame, components/CodeRun.)
import { registerSettingsTab, registerToolView } from '../../components/extensions';
import { lazyComponent } from '../../components/lazy';
import { registerToolProvider } from '../../state/tool-registry';
import { RunOutput } from './RunOutput';
import { conversationFile } from '../files';
import { makeRunJavaScriptTool, RUN_JAVASCRIPT } from './tool';
import { t } from './messages';
import { conversations } from '../../state/conversations';
import { isSkillPath, resolveModelPath } from '../../lib/model-path';
import { TranslatedError } from '../../lib/i18n';

registerToolProvider({
  id: 'sandbox',
  label: () => t('tabLabel'),
  // The code reads files as text: one that is not text is not found for it. By id or path in the working folder (the
  // folder as it is now: a file written earlier in this answer may have made it), absolute paths as the resolver reads
  // them, whose refusals say what to name instead; not a skill's files
  tools: ({ conv, history }) => [
    makeRunJavaScriptTool(async (path) => {
      if (isSkillPath(path)) throw new TranslatedError(() => t('tool.skillFile', { path }));
      const dir = conversations.value.find((c) => c.id === conv.id)?.workDir ?? '';
      const f = (await conversationFile(conv, history, path)) ?? (await conversationFile(conv, history, resolveModelPath(path, { workDir: dir, skills: [] }, 'read').inner));
      return f && typeof f.data === 'string' ? { text: f.data } : undefined;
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
