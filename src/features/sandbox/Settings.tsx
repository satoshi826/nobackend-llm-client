// Settings → コードの実行: the sandbox, for chat (the JavaScript tool, "Run" on code blocks) and files (HTML / SVG)
import { saveSettings, settings } from '../../state/settings';
import { Group, PermissionRow, ToggleRow } from '../../components/settings-ui';
import { RUN_JAVASCRIPT } from '../files';
import { sandboxSettings } from './state';
import { t } from './messages';

export function SandboxSettings() {
  const s = settings.value;
  return (
    <div class="space-y-8">
      <Group note={t('settings.desc')}>
        <PermissionRow label={t('settings.tool')} hint={t('settings.toolDesc')} tools={[RUN_JAVASCRIPT]} />
        <ToggleRow checked={s.codeRunButtons} onChange={(v) => saveSettings({ codeRunButtons: v })} label={t('settings.runButtons')} hint={t('settings.runButtonsDesc')} />
        <ToggleRow checked={s.htmlFilePreview} onChange={(v) => saveSettings({ htmlFilePreview: v })} label={t('settings.htmlPreview')} hint={t('settings.htmlPreviewDesc')} />
      </Group>
      <Group title={t('settings.developer')} footer={t('settings.codeNetworkNote')}>
        <ToggleRow checked={sandboxSettings.value.value.codeNetwork} onChange={(v) => void sandboxSettings.save({ codeNetwork: v })} label={t('settings.codeNetwork')} hint={t('settings.codeNetworkDesc')} />
      </Group>
    </div>
  );
}
