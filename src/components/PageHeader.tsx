// The bar at the top of each main view (chat, file manager, file viewer): one height and one menu button for all
import type { ComponentChildren } from 'preact';
import { sidebarFolded, sidebarOpen } from '../state/screen/ui';
import { LiveMark } from './LiveMark';
import { Icon, IconButton, cx } from './ui';
import { t } from './messages';

/** wrap: let the contents take two rows on narrow screens. Children placed `absolute inset-0` cover the whole bar */
export function PageHeader({ wrap, children }: { wrap?: boolean; children: ComponentChildren }) {
  return (
    <header class={cx('glass-deep relative mx-2 mt-2 flex min-h-12 items-center gap-1 rounded-2xl px-2 py-1.5 sm:mx-3 md:mx-0 md:mt-0', wrap && 'flex-wrap')}>
      <IconButton class={cx('relative', !sidebarFolded.value && 'md:hidden')} label={t('pageHeader.menu')} onClick={() => (sidebarOpen.value = true)}>
        <Icon name="menu" class="size-5" />
        <LiveMark class="absolute top-0.5 right-0.5" />
      </IconButton>
      {children}
    </header>
  );
}
