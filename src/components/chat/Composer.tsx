// The input box. Everything beyond typing and sending (attachments, skills, web search, image mode, ...)
// comes from composer add-ons that features register (components/extensions.ts).
// Layout: inside the box, one line by default = 'inside' add-ons (attach) | text | send;
// below the box = a row of chips for the other add-ons, and the model on the right.
// A mode (image, video) puts its own parts in the box before and after the text, and its model in place of the chat's.
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { currentConv, currentDraft, isStreaming } from '../../state/screen/open';
import { giveBack, sendable, setDraftText, takeDraft } from '../../state/drafts';
import { modelOf, providerById } from '../../state/models';
import { openModelPicker, composerFocus } from '../../state/screen/ui';
import { getPreset } from '../../lib/providers/registry';
import { cancelSuggestions } from '../../state/suggestions';
import { stopGeneration } from '../../state/runs';
import { sendMessage } from '../../state/generation';
import { needsSetup } from '../../state/screen/setup';
import { keyboardUp, sendPressed } from '../../state/screen/pane';
import { messageSent } from '../../state/scene-notes';
import { turnOf } from '../../state/waiting';
import { activeComposerMode, visibleComposerAddons, type ComposerApi } from '../extensions';
import { Icon, IconButton, cx } from '../ui';
import { touchDevice } from '../device';
import { t } from './messages';
import { WaitingMessages } from './WaitingMessages';

/** The chat model, bottom right of the input box. Only "private" is marked (lock); the rest is in the tooltip */
function ModelButton() {
  const conv = currentConv.value;
  const model = modelOf(conv.providerId, conv.modelId);
  const cfg = providerById(conv.providerId);
  const copy = cfg ? (getPreset(cfg.id).copy ?? {}) : {};
  const note =
    model?.privacy === 'private'
      ? (copy.private ?? t('header.privateTitle'))
      : model?.privacy === 'anonymized'
        ? (copy.relayed ?? t('header.relayedTitle'))
        : model?.privacy === 'device'
          ? copy.device
          : model?.privacy === 'cloud'
            ? copy.cloud
            : model?.privacy === 'unknown'
          ? t('header.byProviderTitle')
          : '';
  return (
    <button
      type="button"
      class="group flex min-w-0 items-center gap-1 rounded-full px-2.5 py-1.5 text-xs text-muted transition duration-200 hover:bg-glass-strong hover:text-ink active:scale-[.97]"
      onClick={() => openModelPicker()}
      data-tip={note ? `${t('header.chooseModel')}
${note}` : t('header.chooseModel')}
      aria-label={`${t('header.chooseModel')}: ${model?.name ?? conv.modelId}`}
    >
      <span class="max-w-[14rem] truncate">{model?.name ?? (conv.modelId || t('header.noModel'))}</span>
      <Icon name="chevron-down" class="size-3 shrink-0 text-faint transition-transform duration-200 group-hover:translate-y-px" />
    </button>
  );
}

/** Stop and Send, as large as each other: the one that is not the main one has an outline, which takes a pixel of its padding */
const round = (main: boolean) => cx('shrink-0 rounded-full!', main ? 'p-2!' : 'p-[7px]!');

export function Composer() {
  const conv = currentConv.value;
  // The open conversation's own draft: another chosen, its text takes this one's place as the box is drawn
  const text = currentDraft.value.text;
  const setText = (v: string) => setDraftText(conv.id, v);
  const ref = useRef<HTMLTextAreaElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const streaming = isStreaming.value;

  // The focus moves as the input box is drawn, not a frame later, when what is typed meanwhile would be lost
  const focusAsked = composerFocus.value;
  useLayoutEffect(() => {
    if (focusAsked) ref.current?.focus();
  }, [focusAsked]);
  // As it is drawn: another conversation's draft takes this one's place without a frame at the old height
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 240) + 'px';
  }, [text]);
  useLayoutEffect(() => {
    if (!touchDevice) ref.current?.focus(); // on touch devices it would bring up the keyboard over the conversation
  }, [conv.id, conv.temporary]);

  const active = activeComposerMode(conv);
  const addons = visibleComposerAddons(conv);
  const api: ComposerApi = { text, setText, focus: () => ref.current?.focus(), box: boxRef.current };
  // A mode sends only when it can (e.g. its model is ready) and nothing runs. A chat message needs a chosen model, and
  // waits for its turn while an answer is being written; one whose turn did not come is sent with what is typed
  const canSend = active ? !!text.trim() && active.mode.ready && !streaming : !!conv.modelId && (sendable(currentDraft.value) || (!!conv.waiting?.length && !turnOf(conv.id)));
  // Stop's place, kept while what is typed as an answer ends is still there, so that its lines do not break anew
  const stopPlace = useRef(false);
  stopPlace.current = streaming || (stopPlace.current && !!text);

  const submit = async () => {
    if (!canSend) return;
    // No provider or key yet (e.g. a conversation from a backup): what is missing shows, and the text stays for then
    if (!active && needsSetup()) return;
    sendPressed();
    if (active) {
      setText('');
      messageSent(conv.id);
      return void active.mode.send(text, conv);
    }
    const sent = takeDraft(conv.id);
    // Not sent (e.g. it could not be saved): it comes back to its conversation's box
    if (!(await sendMessage(conv, sent))) giveBack(conv.id, sent);
  };
  // Files dropped or pasted: to the active mode when it takes them, else to the add-on that takes files (attaching)
  const takeFiles = (files: File[]) => {
    if (!files.length) return false;
    if (active) return !!active.mode.takeFiles?.(files);
    for (const a of addons) {
      if (!a.onFiles) continue;
      a.onFiles(files, conv);
      return true;
    }
    return false;
  };
  const dropsFiles = active ? !!active.mode.takeFiles : addons.some((a) => a.onFiles);
  const placeholder = active ? (touchDevice ? active.mode.touchPlaceholder : active.mode.placeholder) : t('composer.placeholder');
  const inside = addons.filter((a) => a.Button && a.placement === 'inside');
  const below = addons.filter((a) => a.Button && a.placement !== 'inside');
  const Mode = active?.mode;
  // Kept after the mode goes off, so its edge fades out in its colours
  const lastMode = useRef<string>(undefined);
  if (Mode) lastMode.current = Mode.id;

  // 16px wider than the message column on each side (max-w-3xl + 2rem), so text scrolling under it never shows past its rounded corners
  return (
    <div class="mx-auto w-full max-w-[calc(48rem+2rem)] px-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:px-3 md:px-0 md:pb-0">
      <div
        ref={boxRef}
        data-composer-box
        data-mode={lastMode.current}
        class={cx(
          // A mode's edge, in its colours, fades in and out (styles.css: mode-edge)
          'glass-deep mode-edge rounded-[22px] transition-colors duration-200 focus-within:border-line-strong',
          Mode && 'is-on',
          dragging && 'border-accent! ring-2 ring-accent/40'
        )}
        onDragOver={(e) => {
          if (!dropsFiles || !e.dataTransfer?.types.includes('Files')) return;
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          setDragging(false);
          if (!dropsFiles || !e.dataTransfer?.files.length) return;
          e.preventDefault();
          takeFiles([...e.dataTransfer.files]);
        }}
      >
        <WaitingMessages />
        {addons.map((a) => a.Above && <a.Above key={a.id} conv={conv} api={api} />)}
        {/* One line by default: attach | text | send; the text grows upward and the buttons stay at the bottom */}
        <div class="flex items-end gap-0.5 p-1.5">
          {inside.map((a) => a.Button && <a.Button key={a.id} conv={conv} />)}
          {Mode?.Start && <Mode.Start api={api} />}
          <textarea
          ref={ref}
          rows={1}
          value={text}
          placeholder={placeholder}
          aria-label={t('composer.label')}
          // On a phone the keyboard takes the screen's lower half: a sheet at half folds to its bar (state/screen/pane.ts)
          onFocus={keyboardUp}
          class={cx('block max-h-60 min-w-0 flex-1 resize-none bg-transparent py-1 font-body text-[15px] leading-6 text-ink-strong outline-none placeholder:text-faint', inside.length || Mode?.Start ? 'pr-1 pl-0' : 'px-2.5')}
          onPaste={(e) => {
            const files = [...(e.clipboardData?.files ?? [])];
            if (files.length && takeFiles(files)) e.preventDefault();
          }}
          onInput={(e) => {
            const v = e.currentTarget.value;
            // Once the user starts typing, in-progress reply suggestions are no longer needed
            if (v && !text) cancelSuggestions(conv.id);
            setText(v);
          }}
          onKeyDown={(e) => {
            for (const a of addons) if (a.onKeyDown?.(e, api)) return;
            if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !touchDevice) {
              e.preventDefault();
              void submit();
            }
          }}
        />
          {Mode?.End && <Mode.End api={api} />}
          {/* Each keeps its place, so that a press meant for one never lands on the other as an answer starts or ends;
              the main one is what the user is about to do */}
          {stopPlace.current && (
            <IconButton variant={!canSend ? 'primary' : 'outline'} label={t('composer.stop')} onClick={() => stopGeneration(conv.id)} class={cx(round(!canSend), 'mr-1', !streaming && 'invisible')}>
              <Icon name="stop" class="size-4" />
            </IconButton>
          )}
          <IconButton variant={!streaming || canSend ? 'primary' : 'outline'} label={Mode ? Mode.sendLabel : t('composer.send')} disabled={!canSend} onClick={() => void submit()} class={round(!streaming || canSend)}>
            <Icon key={Mode ? Mode.sendIcon : 'send'} name={Mode ? Mode.sendIcon : 'send'} class="swap-in size-4" />
          </IconButton>
        </div>
      </div>
      {/* Below the box: the features' chips, and the model (with a mode's options before it) on the right, on one line.
          When it is narrow the chips keep only their icons (their labels: @max-[22rem]:hidden), the options their cost
          (@max-[30rem]:hidden), and the model's name gives way last (ellipsis) */}
      <div class="@container mt-2 flex items-center gap-1.5 px-1">
        {below.map((a) => a.Button && <a.Button key={a.id} conv={conv} />)}
        <div class="flex min-w-0 flex-1 items-center justify-end gap-0.5">
          {Mode?.Options && <Mode.Options />}
          {Mode?.Model ? <Mode.Model /> : <ModelButton />}
        </div>
      </div>
    </div>
  );
}
