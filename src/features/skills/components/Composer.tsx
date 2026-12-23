// Skills in the input box: the "スキル" menu, "/name" suggestions, attached skill chips; and chips on sent messages
import { useEffect, useRef } from 'preact/hooks';
import { signal } from '@preact/signals';
import type { MessageRecord, Skill } from '../../../lib/db/schema';
import { openSettings } from '../../../state/screen/ui';
import type { ComposerApi, NewChatEntry } from '../../../components/extensions';
import { Chip, EmptyState, Icon, cx } from '../../../components/ui';
import { MenuItem, MenuSeparator, Popover } from '../../../components/menu';
import { allSkills } from '../state';
import { attachedSkills, toggleAttachedSkill } from '../screen';
import { t } from '../messages';

/** Skills offered while typing "/name" at the start of the input */
export function slashSuggestions(text: string): Skill[] {
  const [, typed] = /^\/([a-z0-9-]*)$/.exec(text) ?? [];
  return typed === undefined ? [] : allSkills.value.filter((s) => s.name.startsWith(typed) && !attachedSkills.value.includes(s)).slice(0, 6);
}

export function pickSkill(s: Skill, api: ComposerApi) {
  toggleAttachedSkill(s);
  api.setText('');
  api.focus();
}

/** Tab / Enter picks the first suggestion; Backspace in an empty input removes the last attached skill */
export function skillKeys(e: KeyboardEvent, api: ComposerApi): boolean {
  const [first] = slashSuggestions(api.text);
  if (first && (e.key === 'Tab' || (e.key === 'Enter' && !e.isComposing))) {
    e.preventDefault();
    pickSkill(first, api);
    return true;
  }
  const last = attachedSkills.value.at(-1);
  if (e.key === 'Backspace' && !api.text && last) {
    toggleAttachedSkill(last);
    return true;
  }
  return false;
}

function SkillMenu({ anchor, onClose }: { anchor: HTMLElement | null; onClose(): void }) {
  const list = allSkills.value;
  const attached = attachedSkills.value;
  return (
    <Popover anchor={anchor} onClose={onClose} label={t('composer.menu')} class="w-80">
      {list.length === 0 ? (
        <EmptyState icon="book" compact>{t('none')}</EmptyState>
      ) : (
        list.map((s) => (
          <MenuItem
            key={s.id}
            checked={attached.includes(s)}
            icon={<Icon name="check" class={cx('mt-0.5 size-4 shrink-0', attached.includes(s) ? 'text-ink-strong' : 'invisible')} />}
            onSelect={() => toggleAttachedSkill(s)}
          >
            <span class="block font-mono text-sm">{s.name}</span>
            <span class="line-clamp-2 block text-xs text-muted">{s.description}</span>
          </MenuItem>
        ))
      )}
      <MenuSeparator />
      <MenuItem
        icon={<Icon name="settings" class="mt-0.5 size-4 shrink-0 text-muted" />}
        onSelect={() => {
          onClose();
          openSettings('skills');
        }}
      >
        <span class="text-xs text-muted">{t('composer.manage')}</span>
      </MenuItem>
    </Popover>
  );
}

/** The skill menu is open (its chip, or the way in on a new chat's empty screen, opens it) */
const skillMenu = signal(false);
const setMenu = (open: boolean) => (skillMenu.value = open);

/** On a new chat's empty screen: the skill menu of the input box, while there are skills to choose */
export const skillEntry: NewChatEntry = { icon: 'book', label: () => t('composer.entry'), shown: () => allSkills.value.length > 0, run: () => setMenu(true) };

export function SkillButton() {
  const menu = skillMenu.value;
  const wrap = useRef<HTMLDivElement>(null);
  const attached = attachedSkills.value;
  // Not open again when the chip comes back (a mode gave the input box back)
  useEffect(() => () => setMenu(false), []);
  return (
    <div class="relative" ref={wrap}>
      <Chip
        aria-haspopup="menu"
        aria-expanded={menu}
        on={attached.length > 0}
        aria-label={attached.length ? t('composer.buttonCount', { n: attached.length }) : t('composer.button')}
        title={t('composer.buttonTitle')}
        onClick={() => setMenu(!menu)}
      >
        <Icon name="book" class="size-3.5" />
        <span class="@max-[22rem]:hidden">{attached.length ? t('composer.buttonCount', { n: attached.length }) : t('composer.button')}</span>
      </Chip>
      {menu && <SkillMenu anchor={wrap.current} onClose={() => setMenu(false)} />}
    </div>
  );
}

/** "/name" suggestions and the attached skills, above the text area */
export function SkillsAbove({ api }: { api: ComposerApi }) {
  const suggestions = slashSuggestions(api.text);
  const attached = attachedSkills.value;
  return (
    <>
      {suggestions.length > 0 && (
        // A suggestion list: typing goes on in the input box (no focus move); a press outside clears the text's "/"
        <Popover anchor={api.box} role="listbox" label={t('composer.suggestions')} onClose={() => {}} class="w-80">
          {suggestions.map((s, i) => (
            <MenuItem key={s.id} role="option" selected={i === 0} onMouseDown={(e) => e.preventDefault()} onSelect={() => pickSkill(s, api)}>
              <span class="block font-mono text-sm">/{s.name}</span>
              <span class="block truncate text-xs text-muted">{s.description}</span>
            </MenuItem>
          ))}
        </Popover>
      )}
      {attached.length > 0 && (
        <div class="flex flex-wrap gap-1 px-3 pt-2.5">
          {attached.map((s) => (
            <span key={s.id} class="inline-flex items-center gap-1 rounded-full bg-accent-soft py-0.5 pr-1 pl-2 font-mono text-xs text-accent-text">
              <Icon name="book" class="size-3" />
              {s.name}
              <button type="button" aria-label={t('remove', { name: s.name })} data-tip={t('remove', { name: s.name })} class="rounded-full p-0.5 hover:bg-accent-soft" onClick={() => toggleAttachedSkill(s)}>
                <Icon name="x" class="size-3" />
              </button>
            </span>
          ))}
        </div>
      )}
    </>
  );
}

/** Skills picked for a sent message */
export function UserSkills({ m }: { m: MessageRecord }) {
  if (!m.skills?.length) return null;
  return (
    <div class="mb-1 flex max-w-[85%] flex-wrap justify-end gap-1">
      {m.skills.map((s) => (
        <span key={s.name} class="inline-flex items-center gap-1 rounded-full bg-accent-soft px-2 py-0.5 font-mono text-xs text-accent-text" data-tip={t('composer.picked')}>
          <Icon name="book" class="size-3" />
          {s.name}
        </span>
      ))}
    </div>
  );
}
