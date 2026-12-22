// Together: working on the scene with a model that writes it too. What the model changed is taken back or marked, and
// what is selected is pointed at in the chat. The view draws the marks, the workspace the bar over it
// (workspace/ModelChanges.tsx).
import type { Extension } from '../../core/editor';
import { objectPaths } from '../../../../lib/scene/merge';
import { t } from '../../texts';

export const together: Extension = {
  id: 'together',
  commands: [
    {
      id: 'chat.point',
      title: () => t('cmd.point'),
      icon: 'chat',
      when: (e) => e.store.selection.value.ids.length > 0 && !!e.host.chat?.reaches(),
      run: (e) => e.host.chat?.point(objectPaths(e.store.base.value, e.store.selection.value.ids))
    },
    { id: 'changes.takeBack', title: () => t('cmd.takeBack'), when: (e) => e.store.changed.value.length > 0, run: (e) => e.store.takeBack() },
    {
      id: 'changes.mark',
      title: () => t('cmd.mark'),
      when: (e) => e.store.changed.value.length > 0,
      on: (e) => e.store.showing.value === 'marked',
      run: (e) => (e.store.showing.value = e.store.showing.value === 'marked' ? 'bar' : 'marked')
    }
  ]
};
