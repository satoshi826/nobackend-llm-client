// Settings → ファイル
import { useEffect, useState } from 'preact/hooks';
import { Group, PermissionRow, Row, ToggleRow } from '../../../components/settings-ui';
import { Button, Icon } from '../../../components/ui';
import { FILE_TOOLS, FILE_TOOLS_DEFAULT, PREVIEW_PAGE } from '../tools';
import { fileSettings, filesFolder, fileUsage, showInFinder } from '../state';
import { formatNumber } from '../../../lib/i18n';
import { t } from '../messages';
import { sentences } from '../../../components/messages';

export function FilesSettings() {
  const [usage, setUsage] = useState<{ count: number; bytes: number } | null>(null);
  const [folder, setFolder] = useState('');
  useEffect(() => {
    void fileUsage().then(setUsage);
    void filesFolder?.location().then(setFolder);
  }, []);
  return (
    <div class="space-y-8">
      {/* Where they are kept: this browser, or the folder below */}
      <Group note={sentences(t('settings.desc'), !filesFolder && t('settings.stored'), usage && t('settings.count', { n: formatNumber(usage.count) }))} footer={t('settings.attachNote')}>
        <ToggleRow
          checked={fileSettings.value.value.fileTools}
          onChange={(v) => void fileSettings.save({ fileTools: v })}
          label={t('settings.toggle')}
          hint={t('settings.toggleDesc', { before: formatNumber(700), after: formatNumber(2000) })}
        >
          <PermissionRow label={t('settings.permission')} tools={FILE_TOOLS} fallback={FILE_TOOLS_DEFAULT} />
          {/* Trying a page runs the model's scripts (in the sandbox): asked like running code, until the user chooses */}
          <PermissionRow label={t('settings.previewPermission')} tools={[PREVIEW_PAGE]} />
        </ToggleRow>
      </Group>
      {filesFolder && (
        <Group title={t('settings.folder')} footer={t('settings.folderNote')}>
          <Row
            label={folder}
            control={
              <Button variant="outline" class="text-xs" onClick={() => showInFinder()}>
                <Icon name="folder" class="size-3.5" />
                {t('showInFinder')}
              </Button>
            }
          />
        </Group>
      )}
    </div>
  );
}
