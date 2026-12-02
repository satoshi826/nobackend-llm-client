import { useState } from 'preact/hooks';
import { currentConv, updateConversation } from '../state/conversations';
import { textSettings } from '../state/settings';
import { modal, showToast } from '../state/ui';
import { Button, Icon, Modal, TextArea } from './ui';
import { t } from './messages';

export function SystemPromptModal() {
  const conv = currentConv.value;
  const [text, setText] = useState(conv.systemPrompt);

  const apply = async () => {
    await updateConversation({ systemPrompt: text });
    modal.value = null;
  };

  return (
    <Modal title={t('sys.title')} onClose={() => (modal.value = null)} wide>
      <div class="space-y-4">
        <TextArea
          class="h-48 w-full"
          placeholder={t('sys.placeholder')}
          value={text}
          onInput={(e) => setText((e.target as HTMLTextAreaElement).value)}
          aria-label={t('sys.label')}
        />
        <div class="flex flex-wrap gap-2">
          <Button variant="primary" onClick={apply}>
            <Icon name="check" />
            {t('sys.apply')}
          </Button>
          <Button
            variant="outline"
            onClick={async () => {
              await textSettings.save({ defaultSystemPrompt: text });
              showToast(t('sys.madeDefault'));
            }}
          >
            <Icon name="pin" />
            {t('sys.makeDefault')}
          </Button>
          {textSettings.value.value.defaultSystemPrompt && (
            <Button
              onClick={async () => {
                await textSettings.save({ defaultSystemPrompt: '' });
                showToast(t('sys.defaultCleared'));
              }}
            >
              <Icon name="x" />
              {t('sys.clearDefault')}
            </Button>
          )}
        </div>
      </div>
    </Modal>
  );
}
